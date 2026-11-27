import { describe, expect, it } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { envFor, isCredentialFailure, isRateLimitRejection, isSuccess } from './credentials.ts';

describe('envFor', () => {
  it('strips every provider variable, so a stray key can never bill per token', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.ANTHROPIC_BASE_URL = 'https://example.com';
    const env = envFor('subscription');
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;

    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
  });

  it('leaves the environment alone for the api credential', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    expect(envFor('api').ANTHROPIC_API_KEY).toBe('sk-test');
    delete process.env.ANTHROPIC_API_KEY;
  });
});

const assistant = (error?: string) =>
  ({
    type: 'assistant',
    message: { role: 'assistant', content: [] },
    parent_tool_use_id: null,
    session_id: 't',
    ...(error ? { error } : {}),
  }) as unknown as SDKMessage;

describe('failure detection', () => {
  it('recognises a rate limit', () => {
    expect(isRateLimitRejection(assistant('rate_limit'))).toBe(true);
    expect(isRateLimitRejection(assistant())).toBe(false);
  });

  it('recognises account-shaped errors but not a rate limit', () => {
    expect(isCredentialFailure(assistant('authentication_failed'))).toBe(true);
    expect(isCredentialFailure(assistant('rate_limit'))).toBe(false);
    // Retrying an overload on the API key would just fail the same way.
    expect(isCredentialFailure(assistant('overloaded'))).toBe(false);
  });

  it('does not trust a success subtype that carries is_error', () => {
    expect(isSuccess({ subtype: 'success', is_error: false })).toBe(true);
    expect(isSuccess({ subtype: 'success', is_error: true })).toBe(false);
  });
});
