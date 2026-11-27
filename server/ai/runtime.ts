import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import * as store from '../store.ts';
import {
  apiFallbackAvailable, envFor, forcedCredential, isCredentialFailure,
  isRateLimitRejection, isSuccess, subscriptionConnection, type Credential,
} from './credentials.ts';

/**
 * The one place that calls query(). No images: every Active Learn call (judge an answer, extract items from
 * prose) is a fresh, independent, single-turn conversation with no tools.
 *
 * It is also the one place that decides whether a rejected request may retry on
 * the API key. Callers opt in explicitly, and this app never does: a signed-in
 * Claude Code subscription is always used when there is one. The key is used
 * only when there is no Claude Code login to use.
 */

export type RunOutcome =
  | { ok: true; text: string; credential: Credential }
  | { ok: false; reason: 'not_authenticated' | 'rate_limited' | 'timeout' | 'failed'; message: string };

export interface RunOptions {
  purpose: store.RunPurpose;
  prompt: string;
  systemPrompt: string;
  model: string;
  /** Aborts the call so a stuck subprocess can never hang a request. */
  timeoutMs: number;
  allowApiFallback?: boolean;
}

const MESSAGES: Record<'not_authenticated' | 'rate_limited' | 'timeout' | 'failed', string> = {
  not_authenticated: 'Claude isn\'t available. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY in .env, then try again.',
  rate_limited: 'Your Claude usage window is used up for now. Try again later.',
  timeout: 'Claude took too long to answer.',
  failed: 'The call to Claude failed.',
};

export async function runOnce(opts: RunOptions): Promise<RunOutcome> {
  const allowApiFallback = opts.allowApiFallback ?? false;
  // The subscription first. When no Claude Code login can be seen on this
  // machine (none on macOS, or not checkable elsewhere) and ANTHROPIC_API_KEY
  // is set, the key is the credential to use.
  let credential: Credential =
    forcedCredential() ?? (subscriptionConnection() !== 'connected' && apiFallbackAvailable() ? 'api' : 'subscription');

  // One outer loop rather than recursion: at most one retry ever happens,
  // because the second pass always runs as 'api' and so cannot satisfy the
  // fallback condition below.
  for (;;) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), opts.timeoutMs);

    const options: Options = {
      model: opts.model,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: opts.systemPrompt },
      // No filesystem or bash tools, ever. This is a question-and-answer call.
      tools: [],
      allowedTools: [],
      maxTurns: 1,
      env: envFor(credential),
      abortController: abort,
    };

    let finalResult: Extract<SDKMessage, { type: 'result' }> | null = null;
    let apiKeySource: string | undefined;
    let rejected = false;
    let credentialFailure = false;
    let caughtError: Error | null = null;

    try {
      for await (const message of query({ prompt: opts.prompt, options })) {
        const typed = message as SDKMessage;
        // Proof of which credential actually served this: 'none' means the
        // subscription, 'ANTHROPIC_API_KEY' means paying per token.
        if (typed.type === 'system' && typed.subtype === 'init') apiKeySource = typed.apiKeySource;
        if (typed.type === 'assistant') {
          if (isRateLimitRejection(typed)) rejected = true;
          if (isCredentialFailure(typed)) credentialFailure = true;
        }
        if (typed.type === 'rate_limit_event' && isRateLimitRejection(typed)) rejected = true;
        if (typed.type === 'result') finalResult = typed;
      }
    } catch (error) {
      // A credential failure can arrive as a thrown error rather than a
      // message — the CLI exits and the SDK re-throws.
      caughtError = error as Error;
    } finally {
      clearTimeout(timer);
    }

    const subscriptionUnusable = rejected || credentialFailure;

    if (finalResult) {
      store.recordRun(
        opts.purpose,
        credential,
        apiKeySource ?? null,
        isSuccess(finalResult) ? finalResult.subtype : credentialFailure ? 'error_not_authenticated' : rejected ? 'error_rate_limited' : finalResult.subtype,
        finalResult.total_cost_usd ?? null,
      );
    }

    // The reserve tank opens only when the subscription itself could not serve
    // the request, the caller allowed it, and there is a key to use.
    if (subscriptionUnusable && credential === 'subscription' && allowApiFallback && apiFallbackAvailable()) {
      credential = 'api';
      continue;
    }

    if (finalResult && isSuccess(finalResult)) {
      return { ok: true, text: finalResult.result, credential };
    }
    if (credentialFailure) return { ok: false, reason: 'not_authenticated', message: MESSAGES.not_authenticated };
    if (rejected) return { ok: false, reason: 'rate_limited', message: MESSAGES.rate_limited };
    if (abort.signal.aborted) return { ok: false, reason: 'timeout', message: MESSAGES.timeout };
    if (caughtError) {
      console.error('[ai]', opts.purpose, caughtError.message);
      return { ok: false, reason: 'failed', message: `${MESSAGES.failed} (${caughtError.message})` };
    }
    // A 'success' result carrying is_error is the "Not logged in" shape: the
    // login prompt is sitting in .result where the reply would be.
    // (isSuccess's false branch can't express "success but is_error", so the
    // text is read structurally rather than through the narrowed type.)
    const replyText = String((finalResult as { result?: unknown } | null)?.result ?? '');
    if (finalResult && /log ?in|\/login/i.test(replyText)) {
      return { ok: false, reason: 'not_authenticated', message: MESSAGES.not_authenticated };
    }
    return { ok: false, reason: 'failed', message: MESSAGES.failed };
  }
}
