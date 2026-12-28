/**
 * Decodes the raw tool arguments the MCP SDK hands a request handler into typed
 * option objects.
 *
 * The parameter is the SDK's own argument shape (`{[key: string]: unknown}`)
 * rather than a bare `unknown`, so the request handlers in index.ts branch on
 * domain values and no `typeof` check survives outside the decode layer.
 */

import { isNonEmptyString, isNumber, isString } from './decode.js';

/** The argument object the MCP SDK passes to a CallTool request handler. */
export type ToolArguments = { [key: string]: unknown } | undefined;

export interface StatusToolOptions {
  category?: string;
  probe: boolean;
  maxEngines?: number;
}

export interface AutocompleteToolOptions {
  /** Present only when the caller supplied a non-empty string query. */
  query?: string;
}

export function parseStatusToolOptions(args: ToolArguments): StatusToolOptions {
  const options = args ?? {};

  return {
    category: isString(options.category) ? options.category : undefined,
    probe: options.probe === true,
    maxEngines: isNumber(options.max_engines) ? options.max_engines : undefined
  };
}

export function parseAutocompleteToolOptions(args: ToolArguments): AutocompleteToolOptions {
  const options = args ?? {};
  const query = options.query;

  return { query: isNonEmptyString(query) ? query : undefined };
}
