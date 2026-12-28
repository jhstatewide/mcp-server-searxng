import { z } from 'zod';

/**
 * Zod schemas used by McpServer.registerTool. The JSON Schema Tool objects in
 * index.ts remain exported for consumers that use them directly.
 */
export const webSearchInputSchema = {
  query: z.string().describe('Search terms. Example: \'climate change\''),
  max_results: z.number().int().min(1).max(100).default(10).describe('Number of results to return (1-100, default: 10)'),
  offset: z.number().int().min(0).default(0).describe('Number of results to skip (default: 0)'),
  content_length: z.number().int().min(0).max(1000).default(200).describe('Max characters per result (0 for no content, only metadata; 1-1000, default: 200)'),
  page: z.number().int().min(1).default(1).describe('(Advanced) Page number. Usually leave as default.'),
  language: z.string().default('all').describe('Language code (e.g. \'en\', \'all\'). Default: \'all\''),
  time_range: z.enum(['all_time', 'day', 'week', 'month', 'year']).default('all_time').describe('Time range: \'all_time\', \'day\', \'week\', \'month\', \'year\''),
  safesearch: z.number().int().min(0).max(2).default(0).describe('Safe search: 0 (off, default), 1 (moderate), 2 (strict)'),
  categories: z.array(z.string()).optional().describe('SearXNG categories to search (e.g. general, news, images, books, repos, movies). Omit for the instance default. Call searxng_status to list the categories this instance exposes.'),
  engines: z.array(z.string().min(1)).optional().describe('Restrict the search to specific SearXNG engines (e.g. ["bing", "wikipedia"]). Omit to use every enabled engine. Call searxng_status with probe=true to find which engines actually work.'),
  fresh: z.boolean().default(false).describe('Bypass the server-side response cache and query SearXNG again. Default: false')
};

export const statusInputSchema = {
  category: z.string().optional().describe('Category to report engines for. Default: general'),
  probe: z.boolean().default(false).describe('Actively query each enabled engine in the category. Slower. Default: false'),
  max_engines: z.number().int().min(1).max(50).default(10).describe('Maximum number of engines to probe (1-50, default: 10)')
};

export const autocompleteInputSchema = {
  query: z.string().describe('Partial query to complete, e.g. "linu"')
};

const stringOrNumber = z.union([z.string(), z.number()]);

const searchResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  content: z.string().optional(),
  score: z.number().optional(),
  category: z.string().optional(),
  engine: z.string().optional(),
  publishedDate: z.string().optional(),
  img_src: z.string().optional(),
  thumbnail_src: z.string().optional(),
  resolution: z.string().optional(),
  img_format: z.string().optional(),
  author: z.string().optional(),
  length: stringOrNumber.optional(),
  views: stringOrNumber.optional(),
  filesize: stringOrNumber.optional()
}).passthrough();

const searchMetadataSchema = z.object({
  total_results: z.number().optional(),
  query: z.string(),
  status: z.string().optional(),
  time_taken: z.number().optional(),
  warnings: z.array(z.unknown()).optional()
}).passthrough();

export const searchOutputSchema = z.object({
  results: z.array(searchResultSchema),
  metadata: searchMetadataSchema
}).passthrough();

export const statusOutputSchema = z.object({
  instances: z.array(z.unknown()),
  probe: z.object({}).passthrough().optional()
}).passthrough();

export const autocompleteOutputSchema = z.object({
  query: z.string(),
  suggestions: z.array(z.string())
}).passthrough();
