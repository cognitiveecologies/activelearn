/**
 * Every optional capability in one place. Nothing here throws: a missing key
 * degrades one feature rather than stopping the app, and `/api/health` reports
 * what is actually wired.
 */

export function anthropicKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

/**
 * The optional class app: a separate service that keeps a list of classes and
 * records marks (see server/school/client.ts). Off unless SCHOOL_ORIGIN is set:
 * with no origin, nothing is fetched or posted and the screens that only exist
 * for it are hidden.
 */
export function schoolOrigin(): string | null {
  const origin = process.env.SCHOOL_ORIGIN?.trim();
  return origin ? origin.replace(/\/$/, '') : null;
}

export function classAppEnabled(): boolean {
  return schoolOrigin() !== null;
}
