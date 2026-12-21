#!/usr/bin/env node
/**
 * The Taste Canvas MCP server (read-only).
 *   node src/server.js            stdio, for Claude Code, Claude Desktop, Codex, OpenCode, Cursor and any MCP client
 *   node src/server.js --http     Streamable HTTP on 127.0.0.1:3845/mcp, for tools that take a URL instead of a command
 * Do not print to stdout in stdio mode: it is the protocol channel. Logs go to stderr.
 */
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const { loadConfig } = require('./config.js');
const { ReadOnlyClient } = require('./client.js');
const { Library } = require('./library.js');

const json = o => JSON.stringify(o, null, 2);
const ok = o => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : json(o) }] });
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function wrap(fn) {
  return async args => {
    try { return await fn(args); }
    catch (e) { return { isError: true, content: [{ type: 'text', text: String(e && e.message || e) }] }; }
  };
}

function createServer(lib) {
  const server = new McpServer({ name: 'taste-canvas', version: '0.1.0' });

  server.registerTool('search_items', {
    title: 'Search the Taste Canvas library',
    description: 'Find saved inspiration items using the same matching as the canvas "gather" box. Every word must match (title, note, tags, AI subject/description/details/uses, link address, kind photo/link/video, shape portrait/landscape/square, colour names like red or beige, warm/cool). Prefix a word with - to exclude it. Use `group` to look only inside a canvas group (e.g. a canvas named "test"). Returns short summaries; call get_item for the full record and get_image for the picture.',
    inputSchema: {
      query: z.string().default('').describe('Words to match, e.g. "warm portrait mural -flower". May be empty if `group` is given.'),
      group: z.string().optional().describe('Only items in a group whose name contains this text (case-insensitive), or the group id.'),
      where: z.enum(['all', 'canvas', 'inbox']).default('all').describe('canvas = placed on the canvas, inbox = not yet placed.'),
      kind: z.enum(['image', 'link', 'note']).optional(),
      limit: z.number().int().min(1).max(100).default(20),
      refresh: z.boolean().default(false).describe('Re-read the library now instead of using the 30 second cache.'),
    },
    annotations: READ_ONLY,
  }, wrap(async a => ok(await lib.search(a))));

  server.registerTool('ask_canvas', {
    title: 'Ask the canvas in plain language',
    description: 'Describe what you want in your own words ("warm, textured references that suit a calm landing page") and an AI picks the matching items from the library, like the canvas Smart gather (Shift+Enter). Use it when search_items finds nothing because the words are not in any tag. Needs an AI key in the server config; only item text is sent to the AI provider, never pictures. Follow up with get_item / get_image.',
    inputSchema: {
      request: z.string().min(2).describe('What you are looking for or what it is for, in plain words.'),
      group: z.string().optional().describe('Only look inside a group whose name contains this text, or its id.'),
      where: z.enum(['all', 'canvas', 'inbox']).default('all'),
      kind: z.enum(['image', 'link', 'note']).optional(),
      limit: z.number().int().min(1).max(100).default(20),
      refresh: z.boolean().default(false),
    },
    annotations: { ...READ_ONLY, openWorldHint: true },
  }, wrap(async a => ok(await lib.ask(a))));

  server.registerTool('get_item', {
    title: 'Get item details',
    description: 'Everything the canvas lens shows for one item: subject, description, your note, tags, colours (hex and name), details worth noticing, what it could inspire (uses), link, size, group.',
    inputSchema: { id: z.string().describe('Item id from search_items.') },
    annotations: READ_ONLY,
  }, wrap(async ({ id }) => ok(await lib.details(id))));

  server.registerTool('get_image', {
    title: 'Get the image of an item',
    description: 'Returns the actual picture of an item so you can look at it. Also gives the path of a local copy for tools that cannot display images.',
    inputSchema: { id: z.string().describe('Item id from search_items.') },
    annotations: READ_ONLY,
  }, wrap(async ({ id }) => {
    const im = await lib.image(id);
    return { content: [
      { type: 'image', data: im.base64, mimeType: im.mime },
      { type: 'text', text: `${im.label}. Local copy: ${im.file}` },
    ] };
  }));

  server.registerTool('list_groups', {
    title: 'List canvas groups',
    description: 'The named groups on the canvas, with how many items each holds and a few sample titles, plus counts of ungrouped canvas items and the inbox.',
    inputSchema: { refresh: z.boolean().default(false) },
    annotations: READ_ONLY,
  }, wrap(async a => ok(await lib.groups(a))));

  return server;
}

async function main() {
  const cfg = loadConfig();
  const lib = new Library(new ReadOnlyClient(cfg), cfg.cacheDir, cfg.ai);

  if (process.argv.includes('--http')) {
    const http = require('node:http');
    const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const i = process.argv.indexOf('--port');
    const port = Number(i > 0 ? process.argv[i + 1] : process.env.PORT) || 3845;
    http.createServer(async (req, res) => {
      // Loopback only, and refuse browser pages from other sites (DNS-rebinding / drive-by protection).
      const hostOk = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
      const originOk = !req.headers.origin || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin);
      if (!hostOk || !originOk || req.url.split('?')[0] !== '/mcp') { res.writeHead(403).end(); return; }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body; try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined; } catch (e) { res.writeHead(400).end(); return; }
      const server = createServer(lib);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    }).listen(port, '127.0.0.1', () => console.error(`Taste Canvas MCP (read-only) at http://127.0.0.1:${port}/mcp`));
    return;
  }

  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
  await createServer(lib).connect(new StdioServerTransport());
  console.error('Taste Canvas MCP (read-only) ready on stdio');
}

if (require.main === module) main().catch(e => { console.error('taste-canvas-mcp: ' + e.message); process.exit(1); });
module.exports = { createServer };
