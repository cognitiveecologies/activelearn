import { execFileSync } from 'node:child_process';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { anthropicKey } from '../config.ts';

/**
 * The one place that decides which credential a query() call spends.
 *
 * The Agent SDK is the same engine as Claude Code, and the CLI it spawns
 * prefers an API key over the Keychain OAuth credentials whenever both are
 * reachable. dotenv puts ANTHROPIC_API_KEY into process.env and the subprocess
 * inherits process.env by default, so without this every extraction would bill
 * per token for no reason. Withholding those variables from the subprocess is
 * the entire mechanism: the CLI falls through to the subscription.
 *
 * Consequence worth knowing: to use the subscription, the server has to run as
 * the user who is signed in to Claude Code (on macOS, whose Keychain holds
 * `Claude Code-credentials`). A container, another user, or a headless box has
 * nothing to fall through to, and needs ANTHROPIC_API_KEY instead.
 */

export type Credential = 'subscription' | 'api';

/**
 * Any one of these left in the subprocess environment silently redirects
 * billing, so 'subscription' strips the whole family rather than just the key.
 */
const PROVIDER_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
] as const;

export function envFor(credential: Credential): Record<string, string | undefined> {
  const env = { ...process.env };
  if (credential === 'api') return env;
  for (const name of PROVIDER_VARS) delete env[name];
  return env;
}

/** Whether the reserve tank has anything in it. */
export function apiFallbackAvailable(): boolean {
  return anthropicKey() !== null;
}

/** Manual override, for proving the API path still works. Not a user-facing knob. */
export function forcedCredential(): Credential | null {
  const value = process.env.ACTIVELEARN_CREDENTIAL?.trim();
  return value === 'api' || value === 'subscription' ? value : null;
}

/** The subscription window turned this request away. */
export function isRateLimitRejection(message: SDKMessage): boolean {
  if (message.type === 'rate_limit_event') return message.rate_limit_info.status === 'rejected';
  if (message.type === 'assistant') return message.error === 'rate_limit';
  return false;
}

/**
 * Account- and auth-shaped errors, not rate-shaped. Deliberately excludes
 * 'overloaded' and 'server_error': retrying those on the API key would likely
 * fail identically and spend the reserve tank for nothing.
 */
const CREDENTIAL_FAILURE_ERRORS = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'billing_error',
]);

export function isCredentialFailure(message: SDKMessage): boolean {
  return message.type === 'assistant'
    && message.error !== undefined
    && CREDENTIAL_FAILURE_ERRORS.has(message.error);
}

/**
 * `subtype: 'success'` can still carry `is_error: true` — "Not logged in -
 * please run /login" is exactly this, with the login prompt sitting in
 * `.result` where the reply would normally be.
 */
export function isSuccess<T extends { subtype: string; is_error: boolean }>(
  result: T,
): result is T & { subtype: 'success' } {
  return result.subtype === 'success' && !result.is_error;
}

export type Connection = 'connected' | 'not_logged_in' | 'unknown';

let cached: { at: number; value: Connection } | null = null;
const CACHE_MS = 30_000;

/**
 * Whether Claude Code is logged in on this machine — a free check, not a call.
 *
 * `find-generic-password` without -w or -g reports whether the Keychain entry
 * exists without reading the secret, so it neither prompts nor spends anything.
 * Off macOS there is no equivalent we can check, so the answer is 'unknown' and
 * callers should let the attempt itself say. It is a check that the login
 * exists, not that Anthropic is reachable; a real outage still surfaces as a
 * failed call with a clear message.
 */
export function subscriptionConnection(): Connection {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;

  let value: Connection = 'unknown';
  if (process.platform === 'darwin') {
    try {
      execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials'], {
        stdio: 'ignore',
        timeout: 2000,
      });
      value = 'connected';
    } catch {
      value = 'not_logged_in';
    }
  }
  cached = { at: Date.now(), value };
  return value;
}

/** Whether a Claude call is worth attempting at all right now. */
export function claudeUsable(): boolean {
  return subscriptionConnection() !== 'not_logged_in' || apiFallbackAvailable();
}
