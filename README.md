# The Taste Canvas (POC)

A personal inspiration library on a 2D canvas. Snap things on your phone, they land in the desktop app's inbox, you arrange them in groups, and you type a word like `portrait` to pull every match to your cursor.

```
TheTasteCanvas/
  backend/apps-script/   Google Sheets + Drive backend, also serves the phone capture page
  capture/index.html     the same capture page, for hosting anywhere you like later
  desktop/               the Electron canvas app
  docs/                  screenshots from a test run
```

## Your data stays in your Google account

The Taste Canvas has no server of its own. Everything you capture goes into a Google Sheet and a Drive folder that you own:

- The script runs inside your own Google account, as you. Nobody else, including the makers of The Taste Canvas, can see your sheet, your photos or your passcode.
- The only way in is the web app link plus the passcode you choose. Change the passcode in Script Properties any time to lock out an old device.
- You can open the sheet and see every row, export it, or delete it. Stopping is as simple as deleting the sheet and the "The Taste Canvas captures" folder.
- The desktop app keeps a cache of photos on your computer so it doesn't download them twice.

If you share the sheet with someone as viewer or commenter, they can look at your library (the View tab is the easy one to read) but can't change it.

## 1. Backend: your own Google Sheet (about 5 minutes, easiest at a computer)

1. Make a blank Google Sheet, then **Extensions > Apps Script**.
2. Replace everything in `Code.gs` with `backend/apps-script/Code.gs` (one file; the phone page is inside it). Save.
3. **Project Settings** (gear) **> Script Properties > Add script property**: name `PASSCODE`, value any long random string you choose. Treat it like a password.
4. Optional: choose `setup` in the function menu at the top and press **Run**. It builds the tabs and asks for Google's permission (Sheets and Drive) right away.
5. **Deploy > New deployment**, type **Web app**. Execute as **Me**, who has access **Anyone**. Deploy, allow the permission prompts if you skipped step 4, and copy the URL that ends in `/exec`.

After you change `Code.gs` later: **Deploy > Manage deployments > Edit > Version: New version** so the same URL picks it up.

### What's in the sheet, and why editing it won't break anything

- **items** and **groups**: the app's data, one row per capture or group, plus a `json` column with the full record. They carry a "you're editing app data" warning.
- **View**: a newest-first table (captured, kind, title, note, tags, subject, link, photo) built from one formula. Sort it, filter it, copy it, build charts from it.

The script is built to survive hand edits:
- It finds columns by their header names, so you can move columns or add your own; it leaves your extra columns alone.
- On every save it checks that the tabs and headers exist and puts back anything missing, including a deleted tab or header.
- If a row's `json` cell gets damaged, it rebuilds the record from the readable columns.
- Edits you make to **title**, **note** or **tags** in the items tab show up in the app.

Photos go to a Drive folder "The Taste Canvas captures" that the script makes on first use.

To check the script's logic without Google: `node backend/test/sheet-script.test.js` (it runs Code.gs against a small fake of Sheets).

## 2. Phone capture

Open the `/exec` URL in Chrome on your phone, enter the passcode once, then **⋮ > Add to Home screen**. That gives you a one-tap icon.

The page has: Take photo (opens the camera), Upload (several at once), a link box (Reddit, YouTube, Instagram, articles, papers), a note, and "Speak a note" (Chrome's dictation). Photos are shrunk to 1600 px in the background as soon as you pick them, and Save returns at once: uploads continue in the background (three at a time, with a Retry button if one fails). Everything lands in the inbox.

**Speak a note and Google's page frame:** Chrome only lets a page use the microphone if it is the top-level page. Apps Script always serves the `/exec` page inside a Google frame, which blocks dictation (the page says so when it happens). To dictate, host the `capture/` folder on any https static host. For GitHub Pages this repo already has a workflow: push to `main`, then in the repo go to Settings > Pages > Source and choose "GitHub Actions". The page appears at `https://<your-user>.github.io/<repo>/`. Open it on your phone, and enter your `/exec` URL and passcode once. Photos, links and typed notes work from either page.

After editing `capture/index.html`, run `node backend/scripts/sync-capture.js` to copy it into `Code.gs` (`--check` verifies they match), then deploy a new version.

## 3. Desktop app

Needs Node 20 or newer.

```
cd desktop
cp .env.example .env     # then add your OpenRouter and/or Gemini key
npm install
npm start
```

### AI provider: one toggle

`desktop/.env` decides where AI calls go:

```
AI_PROVIDER=openrouter        # the default; set to gemini to call Google directly
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_MODEL=~google/gemini-flash-latest
GEMINI_API_KEY=AIza...
GEMINI_MODEL=gemini-flash-latest
```

- `openrouter` uses OpenRouter with a Gemini model. If OpenRouter has no key yet but `GEMINI_API_KEY` is set, the app uses Gemini directly by itself, so a Gemini key alone is enough to start.
- `gemini` always calls the Gemini API with your Gemini key.
- Restart the app after editing `.env`. Settings shows "Now using: …" so you can see which one is live, and its AI provider menu can override `.env` (leave it on "Use .env" to keep the file in charge). Keys typed in Settings are stored encrypted with the OS keychain where available; keys in `.env` stay in that file, which `.gitignore` keeps out of git.
- Both model names are aliases that follow Google's newest Flash model. I couldn't call either service from my machine, so if one answers "model not found", put a current model name in `OPENROUTER_MODEL` or `GEMINI_MODEL`.

Open **Settings**:
- **Where your library lives**: "Google Sheets", paste the `/exec` URL and the passcode. ("On this computer only" works with no setup, for trying it out.)
- **AI provider and keys** (optional, see above): turn on photo indexing, smart gather and brief generation. The passcode is stored encrypted with the OS keychain where available.

The app checks for new phone captures every 10 seconds (or press **Sync**).

### Using the canvas

| Do this | How |
|---|---|
| Put an item on the canvas | Drag it from the inbox, or "Place on canvas" in the inspector |
| Tools | The vertical icon bar at the bottom right (hover an icon for its name): add images, add link or note, gather, group, synthesize, lens, sync, zoom, settings |
| Add images from the computer | Drop files on the canvas, paste an image (Ctrl+V), or the **Add images** icon |
| Add a link or note | Paste a URL or text on the canvas, or **Add link or note** |
| Pan / zoom | Scroll or trackpad to pan, middle-drag or Space+drag to pan, Ctrl+scroll to zoom |
| **Lens** | Press **L** (or the lens icon), then hover over any item on the canvas or in the inbox to see its attributes: subject, description, tags, colors, details, uses. **Esc** or **L** puts it away |
| Details panel | Closed by default. Click one item to open it on the right (close with ×); it closes when you click empty canvas or select several |
| Select | Click, Shift+click, or drag a box on empty canvas; Ctrl+A selects everything |
| **Gather** | Press `/` (or Ctrl+K), type e.g. `portrait`. Matches light up as you type. **Enter** flies them to your cursor, move the mouse to carry them, click to drop, Esc puts them back |
| Gather scope | With 2+ items selected it searches only the selection. **Tab** switches between selection, whole canvas, canvas + inbox |
| Smart gather | **Shift+Enter** asks the AI which items fit (needs a key), for words no tag contains |
| Group | Select items, press **G**, type a name. Drag the group by its title, resize from the bottom right corner, double-click the title to rename |
| Remove from canvas | Delete key sends selected items back to the inbox (nothing is deleted). Delete on a selected group removes only the frame |
| Brief | Select items or a group, **Synthesize brief**, write what you want to make, **Generate with AI**, then **Export bundle** (a folder with `brief.md`, `references.json` and the images in `refs/`) |

**What the selector matches on:** title, your note, tags, the AI index (subject, description, details, uses, summary), the link's address, the item type (`photo`, `link`, `video`), the shape (`portrait`, `landscape`, `square`, from the image size, so `portrait` works even before indexing), color names from the extracted palette (`red`, `blue`, `beige`…) plus `warm` and `cool`, and `-word` to exclude.

### Stage 1 indexing

- Every photo gets a 5-color palette and its shape locally, with no key.
- Links: the app reads the page's title, description and preview image with no key.
- With an OpenRouter or Gemini key, photos get a title, subject, description, key colors, details worth noticing, tags and uses; links get a summary, tags and uses. It runs automatically on new captures (turn off in Settings) or with **Index again** in the inspector. You can edit title, note and tags any time.
- Cost: each photo is one AI call (an image plus a short answer). Flash models are among the cheapest vision models, and Gemini's free tier may cover light use; check current prices on OpenRouter or Google AI Studio.

## Swapping the database later

The renderer only talks to the interface in `desktop/src/store.js` (`list`, `saveItems`, `deleteItems`, `saveGroups`, `deleteGroups`, `addCapture`, `readImage`). `LocalStore` and `SheetsStore` both implement it. A hosted version needs one more class that calls your own server, and the capture page only needs its `send()` function pointed at that server.

## Not in yet

- **A Claude Home screen widget.** Claude's Android widgets can't open the camera or upload photos, so phone capture is the web page above, added to the Home screen from Chrome.
- Packaged installers (.dmg / .exe). Run with `npm start` for now; `electron-builder` can package it later.
- Quick-assign to a group while capturing on the phone (everything lands in the inbox).
- Video frame grabs, and reading Instagram or Reddit pages that need sign-in (those links save with the URL and your note only).
- Undo, multi-user, and conflict handling if two devices move the same item at the same moment (last save wins).
- Deleting an item in Sheets mode leaves its photo in the Drive folder.

## 4. Web version on GitHub Pages (works on any laptop, nothing to install)

The same canvas runs in the browser. `node web/build.js` assembles it into `_site/` (the canvas at `/`, the phone page at `/capture/`), and a workflow publishes it on every push to `main`.

**One-time setup, in the repo on github.com:**
1. Settings > Pages > Build and deployment > **Source: GitHub Actions**. (Not "Deploy from a branch": the site is assembled from two folders, so it is built by the workflow.)
2. Push to `main` (or Actions > Deploy site > Run workflow). After about a minute the site is at `https://<your-user>.github.io/<repo>/`.

**Using it:** open the site, then **Settings**.
- To use the same library as your phone and desktop app on any laptop: pick "Google Sheets", paste your `/exec` URL and passcode. Do this once per browser.
- "On this computer only" keeps the library in this browser (IndexedDB), with no setup.
- AI (indexing, smart gather, briefs): paste an OpenRouter or Gemini key in Settings. Calls go straight from the browser to the provider.

Settings, keys and the passcode are stored in that browser's local storage, never in the repo. Only use the site on laptops you trust, and do not paste a key into a shared computer.

Differences from the desktop app: a browser can't read other sites' pages, so a saved link is titled from its address (and the AI, if a key is set, works from the address and your note) instead of reading the page and its preview image. **Export bundle** writes the full folder in Chrome or Edge, and only `brief.md` elsewhere. Photos are shrunk to 1600 px in the browser, as on desktop.

### Easier setup for other people, and Google sign-in

`https://<your-user>.github.io/<repo>/setup/` walks anyone through making their own Sheet and backend in five steps (it fills in a passcode or your site's Google client ID for them, tests the link, and makes a one-time phone link). Their data stays in their own Google account.

**Google sign-in instead of a passcode.** The backend also accepts a Google sign-in token from the sheet owner's own Google account (plus any addresses in a script property `ALLOWED_EMAILS`, comma separated). Nobody types or stores a password. One-time setup by whoever hosts the site:
1. console.cloud.google.com: create a project, then **APIs & Services > OAuth consent screen** (External; scopes: just the defaults, `openid` and `email`; publish it to Production, no review is needed for these).
2. **Credentials > Create credentials > OAuth client ID > Web application**. Under **Authorized JavaScript origins** add `https://<your-user>.github.io`. Copy the client ID.
3. Put it in `web/site-config.js` (`clientId`), push. The client ID is public by design, not a secret.
4. In the canvas Settings (or on `/setup/`) choose "Google sign-in". Everyone who uses the site can now lock their own backend to their own Google account with no setup of their own.

If you already deployed `Code.gs` before this change: paste the new version, run `setup` once (Google asks for one new permission, to call Google's token check), then **Deploy > Manage deployments > Edit > New version**. The desktop app and the Apps Script page still use the passcode, so keep one set if you use those.
