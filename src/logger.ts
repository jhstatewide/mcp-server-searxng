/**
 * Centralised process logging.
 *
 * This is the one place console output is allowed: pi-lens's
 * `no-console-except-error` rule names `**\/logger.ts` as the sanctioned
 * location for it, so every other module imports from here.
 *
 * Values are passed as separate console arguments rather than interpolated into
 * the format string. `console.error('Error:', message)` cannot be turned into a
 * forged log line by a `%s`/`%d` sequence inside the message, which is exactly
 * what the Semgrep `unsafe-formatstring` rule flagged in the previous
 * ``console.error(`Error: ${message}`)`` form.
 */

import { isString } from './decode.js';

const DEBUG = process.env.MCP_SEARXNG_DEBUG === 'true';
// Tests assert behaviour, not log output; silencing keeps their console clean.
// (search-handler.ts used to guard its own logError this way.)
const SILENT = process.env.NODE_ENV === 'test';

/**
 * Sink for an arbitrary log payload. `unknown` is correct here — this is the
 * opaque-payload sink shape pi-lens's `no-unknown-parameters` note calls out.
 */
function renderContext<T>(context: T): string {
  if (isString(context)) {
    return context;
  }

  try {
    return JSON.stringify(context, null, 2);
  } catch {
    // Circular or otherwise non-serialisable: fall back to the default string form.
    return String(context);
  }
}

export function logError(message: string, context?: unknown): void {
  if (SILENT) {
    return;
  }

  if (context === undefined) {
    console.error('Error:', message);
    return;
  }

  console.error('Error:', message, renderContext(context));
}

export function logDebug(message: string, context?: unknown): void {
  if (!DEBUG) {
    return;
  }

  if (context === undefined) {
    console.error('Debug:', message);
    return;
  }

  console.error('Debug:', message, renderContext(context));
}
