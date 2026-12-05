import { parseBoolEnv as parseBoolEnvUtil, readEnvVar, readIntEnv, readPortEnv } from '@chrischall/mcp-utils';
import { DEFAULT_CALLER, DEFAULT_LOCALE } from './protocol.js';

/**
 * True when a boolean-shaped env var is set to "1", "true", "yes", or "on"
 * (case-insensitive, trimmed). Anything else — unset, empty, or other values —
 * is false. Used for ALLTRAILS_DEBUG_LOG.
 *
 * Delegates to @chrischall/mcp-utils' `parseBoolEnv`.
 */
export function parseBoolEnv(name: string): boolean {
  return parseBoolEnvUtil(name);
}

/** The `x-at-caller` header. Override with ALLTRAILS_CALLER. */
export function getCaller(): string {
  return readEnvVar('ALLTRAILS_CALLER') ?? DEFAULT_CALLER;
}

/** The `x-language-locale` header. Override with ALLTRAILS_LOCALE. */
export function getLocale(): string {
  return readEnvVar('ALLTRAILS_LOCALE') ?? DEFAULT_LOCALE;
}

/**
 * Explicit AllTrails numeric user id for the per-user endpoints (saved lists,
 * completed trails, feed). Optional: when unset, those tools resolve the
 * current user's id via `GET /api/alltrails/me`. Set ALLTRAILS_USER_ID to skip
 * that lookup (or to target a public profile other than your own).
 */
export function getConfiguredUserId(): string | undefined {
  return readEnvVar('ALLTRAILS_USER_ID');
}

// Per-request timeout. Overridable via ALLTRAILS_REQUEST_TIMEOUT_MS. The 30s
// default is comfortably above AllTrails' typical latency but low enough that a
// stuck upstream (or a DataDome challenge that never resolves) fails fast
// instead of burning the MCP client-side budget.
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export function getRequestTimeoutMs(): number {
  return (
    readIntEnv('ALLTRAILS_REQUEST_TIMEOUT_MS', { min: 1 }) ??
    DEFAULT_REQUEST_TIMEOUT_MS
  );
}

// The fetchproxy concentrator port override. Unset (the normal case) returns
// undefined, so @fetchproxy/server applies its own `FETCHPROXY_WS_PORT ?? 37149`
// default — the port the whole fleet and the ContextMint Bridge extension share
// (FETCHPROXY_DEFAULT_PORT). Set ALLTRAILS_WS_PORT only for local development,
// test isolation, or a hosted runner's per-registration port.
export function getWsPort(): number | undefined {
  return readPortEnv('ALLTRAILS_WS_PORT');
}

// Set ALLTRAILS_DEBUG_LOG=1 (or true/yes/on) to log every request/response to
// stderr: method, path, status, response byte length, and a bounded,
// secret-redacted prefix of the request body. Response bodies are never
// logged (they carry profile/feed PII). Diagnostic only — never in normal use.
export function debugLogEnabled(): boolean {
  return parseBoolEnv('ALLTRAILS_DEBUG_LOG');
}
