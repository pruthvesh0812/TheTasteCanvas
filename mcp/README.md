# The Taste Canvas MCP server (read-only)

Lets any MCP client (Claude Code, Claude Desktop, Codex, OpenCode, Cursor, Paper, …) read your canvas library, e.g. *"take some inspiration from my test canvas that suits our main landing page"*.

It runs on your computer, reads the library through your Apps Script `/exec` link and passcode, and can only send the backend's `list` and `image` actions. It cannot move, save, group or delete anything (enforced in `src/client.js`, covered by a test).

| Tool | What it does |
|---|---|
| `search_items` | Same matching as the canvas gather box (words, `-exclude`, colours, `warm`/`cool`, `portrait`…). Optional `group`, `where` (canvas/inbox), `kind`, `limit`. |
| `ask_canvas` | Plain-language search ("calm warm textures for a landing page"), like Shift+Enter smart gather. Needs an AI key (below). |
| `get_item` | The lens: subject, description, note, tags, colours (hex + name), details, uses, link, group. |
| `get_image` | The actual picture, plus a path to a local copy for tools that can't show images. |
| `list_groups` | Canvas groups with counts and sample titles, plus ungrouped and inbox counts. |

## Setup

```
cd mcp
npm install
cp config.example.json config.json   # then edit it
```

`config.json` (git-ignored, never committed) holds your link and passcode:

```json
{ "endpoint": "https://script.google.com/macros/s/…/exec", "passcode": "…",
  "ai": { "provider": "gemini", "geminiKey": "…" } }
```

The `ai` block is optional and only used by `ask_canvas` (also accepted as env vars `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `AI_PROVIDER`). `ask_canvas` sends each item's text (title, tags, notes…) to that provider, never pictures. Everything else works without a key.

Instead of the file you can set `TASTE_CANVAS_URL` and `TASTE_CANVAS_PASSCODE`, or point `TASTE_CANVAS_CONFIG` at a file elsewhere. Needs Node 20+. Check it with `npm test`.

## Add it to a client

Use the absolute path to `mcp/src/server.js` on your machine (it reads `config.json` next to it, so no secrets go in the client's settings).

**Claude Code**
```
claude mcp add taste-canvas -- node /absolute/path/to/TheTasteCanvas/mcp/src/server.js
```
(add `--scope user` to have it in every project)

**Claude Desktop**: Settings > Developer > Edit Config, add inside `mcpServers`, then restart:
```json
"taste-canvas": { "command": "node", "args": ["/absolute/path/to/TheTasteCanvas/mcp/src/server.js"] }
```

**Codex** (`~/.codex/config.toml`)
```toml
[mcp_servers.taste-canvas]
command = "node"
args = ["/absolute/path/to/TheTasteCanvas/mcp/src/server.js"]
```

**OpenCode** (`opencode.json`)
```json
{ "mcp": { "taste-canvas": { "type": "local", "command": ["node", "/absolute/path/to/TheTasteCanvas/mcp/src/server.js"] } } }
```

**Cursor and most others**: the same `command` + `args` JSON as Claude Desktop (`mcp.json`).

**Tools that only accept a URL** (some design tools): run `node src/server.js --http` (add `--port 4000` to change from 3845) and give them `http://127.0.0.1:3845/mcp`. It listens on this computer only and refuses requests from web pages on other sites.

## Notes

- The library is cached for 30 seconds; pass `refresh: true` to re-read.
- Images are cached in `mcp/.cache/` (git-ignored). Link previews that were saved only on the desktop app's computer can't be fetched and say so.
- The backend's `list` action tidies the Sheet's tabs and headers if they are missing, as it does for the desktop app. It never changes your items.
