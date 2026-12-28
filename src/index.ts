#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';

// Import ParallelSearchHandler and error helpers from search-handler.ts
import { ParallelSearchHandler, AggregateSearchError, getHint } from './search-handler.js';
// Import utility functions from utils.ts
import { buildStructuredResponse, isWebSearchArgs } from './utils.js';
import type { SearxngResponse, WebSearchParams } from './types.js';
import { buildStatusReport, fetchSuggestions, loadInstanceCategories } from './instance-config.js';
import { logDebug, logError } from './logger.js';
import { parseAutocompleteToolOptions, parseStatusToolOptions } from './tool-args.js';
import type { ToolArguments } from './tool-args.js';
import {
  autocompleteInputSchema,
  autocompleteOutputSchema,
  searchOutputSchema,
  statusInputSchema,
  statusOutputSchema,
  webSearchInputSchema
} from './tool-schemas.js';
import { isString } from './decode.js';

// Read the version directly rather than via createRequire('../package.json'): a
// JSON import needs `with { type: 'json' }`, which requires Node >= 20.10 and
// would narrow this package's runtime support. This is the same read the
// --version path below performs, so the value and failure mode are unchanged.
//
// JSON.parse and new URL both throw on malformed input, so the read is guarded:
// a packaging error is logged and the server still starts, since the version
// string is cosmetic (the search path never depends on it).
function parsePackageVersion(): string {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return isString(parsed.version) ? parsed.version : '0.0.0';
  } catch (error) {
    logError('Unable to read package version', error);
    return '0.0.0';
  }
}

const version = parsePackageVersion();

// Primary SearXNG instances for fallback
export const SEARXNG_INSTANCES = process.env.SEARXNG_INSTANCES 
  ? process.env.SEARXNG_INSTANCES.split(',')
  : ['http://localhost:8080'];

const PARAMETER_HELP = `
# Pagination: Use offset (not page) - offset=0=first result, offset=10=11th result
# Example: offset=39, max_results=4 gets results 40-43
`;

const SEARCH_OUTPUT_SCHEMA: NonNullable<Tool['outputSchema']> = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          url: { type: 'string' },
          content: { type: 'string' },
          score: { type: 'number' },
          category: { type: 'string' },
          engine: { type: 'string' },
          publishedDate: { type: 'string' },
          img_src: { type: 'string' },
          thumbnail_src: { type: 'string' },
          resolution: { type: 'string' },
          img_format: { type: 'string' },
          author: { type: 'string' },
          length: { type: ['string', 'number'] },
          views: { type: ['string', 'number'] },
          filesize: { type: ['string', 'number'] }
        },
        required: ['title', 'url']
      }
    },
    metadata: {
      type: 'object',
      properties: {
        total_results: { type: 'number' },
        query: { type: 'string' },
        status: { type: 'string' },
        time_taken: { type: 'number' },
        warnings: { type: 'array' }
      },
      required: ['query']
    }
  },
  required: ['results', 'metadata']
};

const STATUS_OUTPUT_SCHEMA: NonNullable<Tool['outputSchema']> = {
  type: 'object',
  properties: {
    instances: { type: 'array' },
    probe: { type: 'object' }
  },
  required: ['instances']
};

const AUTOCOMPLETE_OUTPUT_SCHEMA: NonNullable<Tool['outputSchema']> = {
  type: 'object',
  properties: {
    query: { type: 'string' },
    suggestions: { type: 'array', items: { type: 'string' } }
  },
  required: ['query', 'suggestions']
};

export const WEB_SEARCH_TOOL: Tool = {
  name: 'web_search',
  description:
    'Performs a web search using SearXNG and returns structured JSON results.\n' +
    '\n' +
    '# IMPORTANT: Pagination is offset-based, NOT page-based.\n' +
    'To get a specific range of results, set \'offset\' to the zero-based index of the first result you want, and \'max_results\' to how many results you want.\n' +
    'For example, to get results 40-43, set offset=39 and max_results=4.\n' +
    PARAMETER_HELP,
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Search terms. Example: \'climate change\''
      },
      max_results: {
        type: 'number',
        description: 'Number of results to return (1-100, default: 10)',
        default: 10,
        minimum: 1,
        maximum: 100
      },
      offset: {
        type: 'number',
        description: 'Number of results to skip (default: 0)',
        default: 0,
        minimum: 0
      },
      content_length: {
        type: 'number',
        description: 'Max characters per result (0 for no content, only metadata; 1-1000, default: 200)',
        default: 200,
        minimum: 0,
        maximum: 1000
      },
      page: {
        type: 'number',
        description: '(Advanced) Page number. Usually leave as default.',
        default: 1
      },
      language: {
        type: 'string',
        description: 'Language code (e.g. \'en\', \'all\'). Default: \'all\'',
        default: 'all'
      },
      time_range: {
        type: 'string',
        enum: ['all_time', 'day', 'week', 'month', 'year'],
        description: 'Time range: \'all_time\', \'day\', \'week\', \'month\', \'year\'',
        default: 'all_time'
      },
      safesearch: {
        type: 'number',
        description: 'Safe search: 0 (off, default), 1 (moderate), 2 (strict)',
        default: 0
      },
      categories: {
        type: 'array',
        items: {
          type: 'string'
        },
        description: 'SearXNG categories to search (e.g. general, news, images, books, repos, movies). Omit for the instance default. Call searxng_status to list the categories this instance exposes.'
      },
      engines: {
        type: 'array',
        items: {
          type: 'string'
        },
        description: 'Restrict the search to specific SearXNG engines (e.g. ["bing", "wikipedia"]). Omit to use every enabled engine. Call searxng_status with probe=true to find which engines actually work.'
      },
      fresh: {
        type: 'boolean',
        description: 'Bypass the server-side response cache and query SearXNG again. Default: false',
        default: false
      }
    },
    required: ['query']
  },
  outputSchema: SEARCH_OUTPUT_SCHEMA
};

const serverConfig = {
  name: '@jharding_npm/mcp-server-searxng',
  version,
  description: 'SearXNG meta search integration for MCP with enhanced error handling and parameter control'
};

export const SEARXNG_STATUS_TOOL: Tool = {
  name: 'searxng_status',
  description:
    'Reports the health and capabilities of the configured SearXNG instances.\n' +
    '\n' +
    'Returns, per instance: whether it is reachable, the categories it exposes, and how many engines are enabled.\n' +
    'Set probe=true to send a minimal query to each enabled engine in the category and report which ones actually return results.\n' +
    'Use this when web_search reports a degraded status, to find out which engines are failing before concluding a topic has no coverage.',
  inputSchema: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        description: 'Category to report engines for. Default: general'
      },
      probe: {
        type: 'boolean',
        description: 'Actively query each enabled engine in the category. Slower. Default: false',
        default: false
      },
      max_engines: {
        type: 'number',
        description: 'Maximum number of engines to probe (1-50, default: 10)',
        default: 10,
        minimum: 1,
        maximum: 50
      }
    }
  },
  outputSchema: STATUS_OUTPUT_SCHEMA
};

export const SEARXNG_AUTOCOMPLETE_TOOL: Tool = {
  name: 'searxng_autocomplete',
  description:
    'Returns query suggestions from the SearXNG instance for a partial query.\n' +
    '\n' +
    'Use this to refine or expand a query before calling web_search, rather than spending a full search on a spelling or phrasing guess.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Partial query to complete, e.g. "linu"'
      }
    },
    required: ['query']
  },
  outputSchema: AUTOCOMPLETE_OUTPUT_SCHEMA
};

const server = new McpServer(
  serverConfig,
  {
    capabilities: {
      tools: {},
    },
  },
);



// Tool handlers
async function handleToolCall(name: string, args: ToolArguments): Promise<CallToolResult> {
  try {
    
    logDebug('Tool request received', { name, args });

    if (name === 'searxng_status') {
      const { category, probe, maxEngines } = parseStatusToolOptions(args);

      const report = await buildStatusReport(SEARXNG_INSTANCES, {
        category,
        probe,
        maxEngines
      });

      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
        // SAFETY: StatusReport is a plain JSON-serialisable object; the protocol types
        // structuredContent as Record<string, unknown>, which an interface is not
        // structurally assignable to without widening.
        structuredContent: report as unknown as { [key: string]: unknown }
      };
    }

    if (name === 'searxng_autocomplete') {
      const { query } = parseAutocompleteToolOptions(args);

      if (query === undefined) {
        return {
          content: [{ type: 'text', text: 'Parameter \'query\' must be a non-empty string' }],
          isError: true
        };
      }

      const suggestions = await fetchSuggestions(SEARXNG_INSTANCES[0], query);

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ query, suggestions }, null, 2)
        }],
        structuredContent: { query, suggestions }
      };
    }

    if (name !== 'web_search') {
      const errorMsg = `Invalid tool: expected 'web_search', got '${name}'`;
      logError(errorMsg);
      return {
        content: [{ type: 'text', text: errorMsg }],
        isError: true,
      };
    }

    if (!args) {
      const errorMsg = 'Missing arguments for web_search';
      logError(errorMsg);
      return {
        content: [{ type: 'text', text: errorMsg }],
        isError: true,
      };
    }

    // Validate arguments with improved validation
    const validation = isWebSearchArgs(args);
    if (!validation.valid) {
      const errorMsg = validation.error || 'Invalid arguments for web_search';
      logError(errorMsg, args);
      
      // For time_range parameter specifically, provide more helpful guidance
      if (errorMsg.includes('time_range') && args.time_range) {
        const receivedValue = String(args.time_range);
        logDebug(`Invalid time_range value received: "${receivedValue}"`, {
          received: receivedValue,
          validValues: ['all_time', 'day', 'week', 'month', 'year']
        });
        
        // Return enhanced error message with examples
        return {
          content: [{ 
            type: 'text', 
            text: `${errorMsg}\n\nYou provided: "${receivedValue}"\nValid examples: "day" (not "1d"), "week" (not "7d"), "month" (not "30d")` 
          }],
          isError: true,
        };
      }
      
      return {
        content: [{ type: 'text', text: errorMsg }],
        isError: true,
      };
    }

    const startTime = Date.now();
    const searchHandler = new ParallelSearchHandler(SEARXNG_INSTANCES);
    // SAFETY: isWebSearchArgs validated the shape above; the MCP SDK types tool
    // arguments as Record<string, unknown>.
    const params = args as unknown as WebSearchParams;
    const data = await searchHandler.search(params);
    const structuredResponse = buildStructuredResponse(data, params.query, params, startTime);

    return {
      content: [{
        type: 'text',
        text: JSON.stringify(structuredResponse, null, 2)
      }],
      // Typed payload alongside the text, so clients can consume results as data.
      // SAFETY: StructuredSearchResponse is a plain JSON-serialisable object; the protocol
      // types structuredContent as Record<string, unknown>, which an interface is not
      // structurally assignable to without widening.
      structuredContent: structuredResponse as unknown as { [key: string]: unknown }
    };
  } catch (error) {
    logError('Search failed', error);

    if (error instanceof AggregateSearchError) {
      const diagnosticResponse = {
        code: 'SEARXNG_SEARCH_FAILED',
        message: 'All configured SearXNG instances failed to return usable search results.',
        retryable: error.diagnostics.some((diagnostic) => diagnostic.retryable),
        hint: getHint(error.diagnostics),
        attempts: error.diagnostics.reduce((total, diagnostic) => total + diagnostic.attempts, 0),
        instances: error.diagnostics
      };

      return {
        content: [{
          type: 'text',
          text: JSON.stringify(diagnosticResponse, null, 2)
        }],
        isError: true
      };
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          code: 'SEARXNG_SEARCH_FAILED',
          message: errorMessage,
          retryable: true,
          hint: 'Retry the search or check the configured SearXNG instance.'
        }, null, 2)
      }],
      isError: true
    };
  }
}

server.registerTool(WEB_SEARCH_TOOL.name, {
  description: WEB_SEARCH_TOOL.description,
  inputSchema: webSearchInputSchema,
  outputSchema: searchOutputSchema
}, async (args) => handleToolCall(WEB_SEARCH_TOOL.name, args));

server.registerTool(SEARXNG_STATUS_TOOL.name, {
  description: SEARXNG_STATUS_TOOL.description,
  inputSchema: statusInputSchema,
  outputSchema: statusOutputSchema
}, async (args) => handleToolCall(SEARXNG_STATUS_TOOL.name, args));

server.registerTool(SEARXNG_AUTOCOMPLETE_TOOL.name, {
  description: SEARXNG_AUTOCOMPLETE_TOOL.description,
  inputSchema: autocompleteInputSchema,
  outputSchema: autocompleteOutputSchema
}, async (args) => handleToolCall(SEARXNG_AUTOCOMPLETE_TOOL.name, args));

export { resetResilienceState } from './resilience.js';

export async function searchWithFallback(params: WebSearchParams): Promise<SearxngResponse> {
  const searchHandler = new ParallelSearchHandler(SEARXNG_INSTANCES);
  return searchHandler.search(params);
}

export async function runServer() {
  // Refresh the cached category list from the instance without blocking startup.
  // Falls back to DEFAULT_CATEGORIES if /config is unavailable.
  void loadInstanceCategories(SEARXNG_INSTANCES[0]);
  await server.connect(new StdioServerTransport());
}

// Start the server only when this file is executed directly (not imported or in tests).
// Comparing resolved file URLs avoids the old heuristic that started a server whenever
// the entry point happened to be named index.js.
export function shouldStartServer(
  argv1: string | undefined,
  importMetaUrl: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!argv1) {
    return false;
  }

  if (env.NODE_ENV?.includes('test')) {
    return false;
  }

  if (argv1.includes('jest')) {
    return false;
  }

  try {
    return importMetaUrl === pathToFileURL(argv1).href;
  } catch {
    return false;
  }
}

const isMainModule = shouldStartServer(process.argv[1], import.meta.url);

logDebug('Server startup check', {
  importMetaUrl: import.meta.url,
  processArgv1: process.argv[1],
  isMainModule,
  endsWithIndex: process.argv[1]?.endsWith('index.js'),
  includesPackageName: process.argv[1]?.includes('mcp-server-searxng')
});

if (isMainModule && process.argv.includes('--version')) {
  // --version writes to stdout by design (CLI contract, not logging).
  process.stdout.write(`${version}\n`);
} else if (isMainModule) {
  logDebug('Starting MCP server...');
  runServer().catch((error) => {
    logError('Failed to start server', error);
    process.exit(1);
  });
} else {
  logDebug('Not starting server - file was imported, not executed directly');
}
