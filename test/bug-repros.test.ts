import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import nock from 'nock';

import { ParallelSearchHandler } from '../src/search-handler';
import {
  isCircuitOpen,
  resetResilienceState,
  resilienceCacheKey
} from '../src/resilience';
import { buildStructuredResponse, isWebSearchArgs } from '../src/utils';
import type { SearxngResponse, WebSearchParams } from '../src/types';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

function readProjectFile(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

function result(title: string, url: string) {
  return { title, url };
}

function structuredTitles(data: SearxngResponse, params: WebSearchParams): string[] {
  return buildStructuredResponse(data, params.query, params).results.map((item) => item.title);
}

describe('reported bug reproductions', () => {
  beforeEach(() => {
    resetResilienceState();
    nock.cleanAll();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it('does not run the prepare build before Docker has the source files', () => {
    const dockerfile = readProjectFile('../Dockerfile');
    const installAt = dockerfile.indexOf('npm install');
    const sourceAt = dockerfile.indexOf('COPY src ./src');
    const tsconfigAt = dockerfile.indexOf('COPY tsconfig.json ./');
    const installLine = dockerfile.split('\n').find((line) => line.includes('npm install')) || '';
    const ignoresScripts = installLine.includes('--ignore-scripts');

    expect(ignoresScripts || (sourceAt >= 0 && tsconfigAt >= 0 && sourceAt < installAt && tsconfigAt < installAt)).toBe(true);
  });

  it('passes the Smithery URL using the environment variable read by the server', () => {
    const smithery = readProjectFile('../smithery.yaml');
    const server = readProjectFile('../src/index.ts');

    expect(server).toContain('process.env.SEARXNG_INSTANCES');
    expect(smithery).toContain('SEARXNG_INSTANCES:config.searxngUrl');
    expect(smithery).not.toContain('SEARXNG_URL:config.searxngUrl');
  });

  it('uses different cache keys for different engine filters', () => {
    const alpha = resilienceCacheKey({ query: 'q', engines: ['alpha'] });
    const beta = resilienceCacheKey({ query: 'q', engines: ['beta'] });

    expect(alpha).not.toBe(beta);
  });

  it('fetches enough pages to satisfy max_results when offset is zero', async () => {
    const instance = 'https://bug-pagination';
    nock(instance)
      .persist()
      .post('/search')
      .reply(200, (_uri: string, requestBody: unknown) => {
        const params = new URLSearchParams(String(requestBody));
        const page = Number(params.get('pageno') || '1');
        return {
          results: [
            result(`page-${page}-a`, `https://example.com/page-${page}-a`),
            result(`page-${page}-b`, `https://example.com/page-${page}-b`)
          ]
        };
      });

    const params = { query: 'pagination', offset: 0, max_results: 4 };
    const data = await new ParallelSearchHandler([instance]).search(params);

    expect(structuredTitles(data, params)).toEqual([
      'page-1-a', 'page-1-b', 'page-2-a', 'page-2-b'
    ]);
  });

  it('rejects non-integer and non-positive numeric arguments', () => {
    const invalidArguments = [
      { query: 'x', page: 0 },
      { query: 'x', page: -1 },
      { query: 'x', page: 1.5 },
      { query: 'x', max_results: 1.5 },
      { query: 'x', offset: 0.5 },
      { query: 'x', content_length: 2.5 }
    ];

    expect(invalidArguments.map((args) => isWebSearchArgs(args).valid)).toEqual(
      invalidArguments.map(() => false)
    );
  });

  it('opens the circuit after a fulfilled challenge response', async () => {
    const instance = 'https://bug-circuit';
    nock(instance)
      .post('/search')
      .reply(200, {
        results: [result('partial', 'https://example.com/partial')],
        unresponsive_engines: [['google', 'CAPTCHA']]
      });

    const data = await new ParallelSearchHandler([instance]).search({ query: 'challenge', max_results: 1 });

    expect(data._resilience?.status).toBe('degraded');
    expect(isCircuitOpen(instance)).toBe(true);
  });

  it('does not change total_results just because the requested offset changes', async () => {
    const instance = 'https://bug-total';
    nock(instance)
      .persist()
      .post('/search')
      .reply(200, (_uri: string, requestBody: unknown) => {
        const params = new URLSearchParams(String(requestBody));
        const page = Number(params.get('pageno') || '1');
        return {
          results: [
            result(`page-${page}-a`, `https://example.com/page-${page}-a`),
            result(`page-${page}-b`, `https://example.com/page-${page}-b`)
          ]
        };
      });

    const handler = new ParallelSearchHandler([instance]);
    const firstParams = { query: 'total', offset: 0, max_results: 2 };
    const laterParams = { query: 'total', offset: 2, max_results: 2 };
    const first = await handler.search(firstParams);
    const later = await handler.search(laterParams);
    const firstOutput = buildStructuredResponse(first, firstParams.query, firstParams);
    const laterOutput = buildStructuredResponse(later, laterParams.query, laterParams);

    expect(laterOutput.metadata.total_results).toBe(firstOutput.metadata.total_results);
  });

  it('runs the validation utility without a module resolution error', () => {
    const build = spawnSync('npm', ['run', 'build'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 30000
    });
    expect(build.status).toBe(0);

    const script = fileURLToPath(new URL('./test-validation.js', import.meta.url));
    const child = spawnSync(process.execPath, [script], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000
    });

    expect(child.status).toBe(0);
  });

  it('keeps the MCP request utility compatible with ESM', () => {
    const source = readProjectFile('./test-mcp-request.js');

    expect(source).not.toMatch(/\brequire\s*\(/);
  });
});
