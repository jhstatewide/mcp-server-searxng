#!/usr/bin/env node

// Exercise the MCP server through the SDK's stdio transport. The transport
// handles newline-delimited JSON-RPC framing and response events for us.

import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const serverPath = fileURLToPath(new URL('../dist/src/index.js', import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: {
    ...process.env,
    MCP_SEARXNG_DEBUG: 'true',
    SEARXNG_INSTANCES: 'http://searxng.lan'
  },
  stderr: 'inherit'
});
const client = new Client(
  { name: 'mcp-request-test', version: '1.0.0' },
  { capabilities: {} }
);

const cases = [
  {
    name: 'valid request',
    params: { name: 'web_search', arguments: { query: 'test query' } }
  },
  {
    name: 'missing required parameter',
    params: { name: 'web_search', arguments: { page: 1 } }
  },
  {
    name: 'invalid parameter type',
    params: { name: 'web_search', arguments: { query: 'test query', page: 'not a number' } }
  },
  {
    name: 'non-existent tool',
    params: { name: 'non_existent_tool', arguments: { query: 'test' } }
  }
];

try {
  await client.connect(transport);

  for (const testCase of cases) {
    console.log(`Testing ${testCase.name}...`);
    try {
      const result = await client.callTool(testCase.params);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.log(`Expected error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
} finally {
  await client.close();
}
