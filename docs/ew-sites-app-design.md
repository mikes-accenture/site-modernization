# Sites app for Experience Workspace: design

Status: phase 1 (read-only console) built and registered on the sandbox site. Author: Mike.
Date: 2026-12-04, updated 2026-12-10.

Related: [Workflows design](./ew-workflows-design.md) (the Checks rule engine and Request publish
step this app reuses).

## Goal

Give authors an AEM-like place to **find, select and work with a site's pages** in Experience
Workspace (EW), without copying URLs between apps, and without being bound to how AEM's Sites
console works.

The app is an EW full-screen app ("Sites"). It shows pages by title with their status, lets
authors act on a selection (request publish, run checks, translate, edit properties, move), and
shows context (references, languages, versions, access) next to the selection. Admins also see
the site's setup (sheets, library, configuration) and a way into permissions.

## Why: what EW does today (from the aem.live EW docs, 2026-12-04)

| Today | Problem for authors |
|---|---|
| The content browser is a file browser: everything in a folder (pages, sheets, `.json`, images) by file name, with group-by-type and type filters. | Authors look for pages by title. Sheets, `/library`, `/.da` and `/.trash` are noise to them. |
| Search finds text in names and in page source (`class="block-name`, `href="…"`). Advanced search can replace text across pages without creating versions. | Powerful for developers, risky and unfamiliar for authors. No search by title, author or template. |
| A page's preview and live status is behind a "More info" popup on each row. | No way to see at a glance which pages are live, out of date, or never published. |
| Multi-select offers copy, cut, delete, preview, publish, share (copy URLs), favourite, rename, and Ask Coworker (the assistant). | No translate, run checks, request publish or bulk properties from a selection. |
| Bulk Operations, Translate and Traverse are separate apps that start with "paste a list of URLs". The documented way to get the list is to select pages, click Share to copy their URLs, open the app, and paste. | The main workflow is copy and paste between apps. |
| Permissions are a settings screen of paths, groups and read/write. | Authors can't see who can edit or publish the folder they're in. |
| Page metadata is edited one page at a time (the editor's Page panel). | Repetitive for campaigns and migrations. |

What we borrow from AEM's Sites console, and what we don't:

| Borrow | Leave behind |
|---|---|
| Pages by title, with template and status at a glance | The fixed content tree and node names |
| Select, then act: one action bar | Modal-heavy wizards for simple actions |
| Side rails for a selection: references, languages, versions, access | Workflow-engine machinery behind every action |
| Templates offered per site and folder | Template authoring as a developer job |
| Permissions shown where the content is | ACL-level detail |

## Principles

1. **Pages, not files.** Show pages by title. Everything else lives in Site setup for admins.
2. **Select once, then act.** No copying URLs between apps.
3. **Context next to the selection.** Status, references, languages and access without opening the page.
4. **Read before you write.** Every change reads the current saved page first and changes only what was asked, so nobody's edits are lost.
5. **Say what we can't do.** When EW or Edge Delivery can't do something yet (batch publish requests, for example), the app says so plainly instead of hiding it.

## Audience and roles

| Who | Sees | How the app knows |
|---|---|---|
| Authors | Pages, actions, status, the rails (Access read-only) | Default |
| Approvers | Same, plus **Publish** next to Request publish | The page status call reports the signed-in person's rights per page (`live.permissions` includes `write`) |
| Admins | Plus ⚙ Site setup (sheets, library, config) and a link from Access to the permissions screen | They can **change** the site's configuration: Document Authoring's `x-da-actions` response header on the config includes `write`. Being able to *read* it isn't enough, because authors need read access too (see "To verify") |

Roles only change what's shown. Edge Delivery and Document Authoring still enforce every
permission on every call, so a hidden button never stands in for a real permission.

## Screens

### 1. Console (default: tree + list)

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Sites ▾ site-modernization     Home › blog                  [ + New page ▾ ]  ⚙ Site setup │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ 🔍 Search titles, descriptions, authors…     Template ▾  Status ▾  Modified ▾  Language ▾ │
│                                                            View:  ☰ List  ▥ Columns  ▦ Cards │
├───────────────┬──────────────────────────────────────────────────────────────────────┤
│ PAGES         │ ☐  Title                        Template     Status          Modified        │
│ ▾ 🏠 Home     │ ─────────────────────────────────────────────────────────────────────────── │
│   ▾ 📁 blog   │ ☐  📄 Trying the Checks panel   Basic page   ● Draft changes Today, Mike     │
│     ▸ 📁 2026 │       /blog/checks-test                      ✗ Checks: 1 to fix               │
│   ▸ 📁 products│ ☐  📄 Spring launch             Basic page   ● Live          2 Dec, Jane     │
│               │       /blog/spring-launch                    ✓ Checks passed                 │
│ ★ Favourites  │ ☐  📄 Why we moved to EDS       Article      ◐ Live, newer   1 Dec, Sam      │
│ 🕘 Recent     │       /blog/why-eds                            preview waiting                │
│               │ ☐  📁 2026                      12 pages                     —               │
└───────────────┴──────────────────────────────────────────────────────────────────────┘
```

- Tree and list show **pages and folders only**, with the same filtering as the Pages panel:
  `fragments`, dot folders and `/library` are hidden, and folders without pages are hidden once a
  background scan has checked them.
- **Title** is the page's `Title` metadata, else its first heading, else its file name. The path
  is shown under it.
- **Columns** view (AEM-style columns) and **Cards** view are alternatives; List is the default.
- **Favourites** and **Recent** are kept per person in the browser.
- **New page ▾** offers the site's templates, as the Pages panel does, with the selected folder
  as the location.

#### Status

| Status | Meaning | Worked out from |
|---|---|---|
| Never published | No live version | Live status is 404 |
| Draft changes | Saved after the last preview | Saved page's last-modified is later than the preview's source time |
| Previewed | Previewed, not live | Preview exists, live doesn't |
| Live | Live and up to date | Live and preview share the same source time, with no later save |
| Live, newer preview waiting | Previewed changes not published yet | Preview is newer than live |

A second line shows the **Checks** result for the page's workflow (passed, number to fix, or
waiting for a sign-off), using the Checks rule engine on the saved page.

### 2. Selection: action bar and side rail

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ✕  3 pages selected (2 in blog, 1 in products)   [ Request publish ] [ Run checks ]           │
│                                                  [ Translate ] [ Edit properties ] [ Move ] [ ⋯ ] │
├───────────────┬───────────────────────────────────────────────┬──────────────────────┤
│ PAGES         │ ☑  📄 Trying the Checks panel  ● Draft changes │ Spring launch         │
│ …             │ ☑  📄 Spring launch            ● Live          │ Properties  References│
│               │ ☐  📄 Why we moved to EDS      ◐ Live, newer   │ Languages  Versions   │
│               │                                              │ Access  Checks        │
│               │                                              │ ───────────────────── │
│               │                                              │ USED BY (3)           │
│               │                                              │ 📄 Home  📄 Blog index │
│               │                                              │ 🧩 nav                │
│               │                                              │ LINKS TO (5)  ▸       │
│               │                                              │ ⚠ 1 link to an        │
│               │                                              │   unpublished page    │
└───────────────┴──────────────────────────────────────────────┴──────────────────────┘
```

- The selection **survives browsing**, so it can span folders.
- ⋯ holds copy, duplicate, preview, delete (offers to unpublish first, as EW does), copy URLs.
- Approvers also see **Publish** in the bar (see Roles).
- The side rail shows the last-clicked page:

| Tab | Shows | Source |
|---|---|---|
| Properties | The page's metadata, read-only, with Edit | Saved page |
| References | Used by, links to, and links to unpublished pages | Link map (see Data) |
| Languages | Which locales have this page, and whether they're older than the source | Translation config and the locale folders |
| Versions | Version history, with a link to compare in the editor | DA versions |
| Access | Who can read and write this folder; for admins, a link to permissions | Org and site permission sheets |
| Checks | Each step's result | Checks rule engine |

### 3. Edit properties (several pages)

```
┌─────────────────────────────────────────────┐
│ Edit properties · 3 pages                    │
├─────────────────────────────────────────────┤
│ Template      [ Basic page            ▾ ]    │
│ Author        [ (mixed: Mike, Jane)     ]  ↺ │
│ Tags          [ campaign ✕ ] [ + add ]       │
│               ○ Add to existing  ● Replace   │
│ Robots        [ (not set)             ▾ ]    │
│ Description   (different on each page —      │
│                edit pages one at a time)     │
├─────────────────────────────────────────────┤
│ Only changed fields are saved.  [Cancel] [Save to 3 pages] │
└─────────────────────────────────────────────┘
```

- Fields come from the site's **block options** (the `metadata` rows of the library's options
  sheet, as EW's Page panel uses), so admins define them once. Without options: Title,
  Description, Template, Robots.
- "(mixed …)" means the pages differ; untouched, each keeps its own value.
- Fields that should differ per page (Title, Description) are shown but can't be bulk-set.

### 4. Hand-off to an app

```
┌──────────────────────────────────────────────┐
│ Translate 3 pages                             │
├──────────────────────────────────────────────┤
│ ✓ Trying the Checks panel   /blog/checks-test │
│ ✓ Spring launch             /blog/spring-launch│
│ ⚠ Widget                    /products/widget  │
│     Not previewed yet. Translation needs a    │
│     previewed page. [ Preview it first ]      │
├──────────────────────────────────────────────┤
│ Opens Experience Workspace's Translate app    │
│ with these 3 pages.        [Cancel] [Continue]│
└──────────────────────────────────────────────┘
```

Each action checks its own requirements first (Translate: previewed pages in one site).

## Actions (version 1)

### Request publish and Run checks

- **Run checks** runs each page's workflow (Checks rule engine) on its saved copy and fills in
  the Checks column and rail. No writes.
- **Request publish** first runs the checks, then lists pages as **Ready**, **Not ready**
  (with the reason, e.g. "Stopped at: Legal has reviewed") or **No workflow**.
- **Limitation:** Adobe's Request Publish plugin works on the page open in the editor, one request
  per page, and its service has no documented API. So the app can't send several requests at
  once. For each Ready page it offers **Open to request**, which opens that page in the editor
  with the Checks panel, whose final step opens Request Publish. Batch requests are an Adobe ask
  (see below).
- Approvers can **Publish** ready pages directly (Edge Delivery admin API, with their own
  rights), as EW's content browser already allows. Several pages go as one bulk job, as EW's
  own code does.

### Translate hand-off

- EW's Translate app reads only a project from its address, never a list of pages. Projects are
  JSON files in the site at `/.da/translation/active/{timestamp}.json` holding the title, org,
  site and page paths, and the app pre-fills its first step from them.
- The app saves a **draft project** with the selected pages and opens Translate on it, so the
  author lands on the first step with the pages filled in.
- **Risk:** that file format is internal to Adobe's app, not a documented interface. If saving or
  opening the draft fails, the app falls back to copying the URLs ("Paste these into Translate").
  A documented hand-off is an Adobe ask.

### Edit properties (bulk)

For each selected page, one at a time:

1. Read the page's current saved source.
2. Change only the edited rows of its metadata block (add the block if missing).
3. Save, then read back and confirm.

The page's other content is never touched. If a page changed between showing the form and saving,
it's re-read and the edit applied to the new version; if the edited field itself changed
meanwhile, that page is skipped and reported. A summary lists saved, skipped and failed pages.

### Move with link warnings

1. Choose a destination folder. The app checks for name clashes there.
2. Before moving, it shows **pages that link to the moved pages** (from the link map), and
   whether the moved pages are previewed or live.
3. It moves with Document Authoring's move call (`POST /move/{org}/{site}{path}`, `destination`).
4. For moved pages that were live, it offers to **add redirects** from the old addresses (a row
   per page in the site's `redirects` sheet) and to **unpublish the old addresses**, since a move
   doesn't take the old preview and live pages down.
5. Updating links in other pages is **not** in version 1. Those pages are listed, with "Open"
   for each, because rewriting other people's pages is the riskiest write in the app.

## Data and performance

| Data | Source | Cost |
|---|---|---|
| Folders, pages | DA list (`/list`) | 1 call per folder, on demand |
| Title, template, author, metadata | Saved page source (`/source`), metadata block | 1 call per page; visible rows only, cached by last-modified |
| Preview and live status, rights | Edge Delivery status (`admin.hlx.page/status/{org}/{site}/main/{path}`), called directly from the app (verified, see below) | 1 call per page; visible rows only |
| Checks | Checks rule engine on the saved source already loaded | No extra calls |
| Link map (used by, links to) | Links read from each page's source during the background scan, cached in a site sheet (e.g. `/.da/sites/links.json`) | 1 call per page for the first scan, then only changed pages |
| Search | Titles and metadata already loaded; the background scan fills in the rest | Grows with the site |
| Access | Org and site config `permissions` sheets | 2 calls |
| Languages | Translation config and the locale folders' listings | A few calls per page |

**Loading order:** the visible folder first (names straight away, titles and status as they
arrive), then a background scan of the whole site at a gentle rate for search, the link map and
hidden-folder detection, as the Pages panel's scan already does. Results are cached per page by
last-modified, so revisits are cheap.

**Rough scale:** a 50-row folder needs about 100 calls (source and status), at 6 at a time, so a
few seconds. A 2,000-page site's first full scan is about 4,000 calls; spread over minutes, in the
background, and cached after.

## Architecture

- An EW full-screen app at `/tools/sites/sites.html` in the site's code, registered in the site
  config's `apps` sheet (title `Sites`, path `https://da.live/app/{org}/{site}/tools/sites/sites`:
  the `apps` path is where the Apps page's card links to, so it's the full app address, not a
  site path). It runs with the signed-in person's credentials through the App SDK.
- **Reuses:**

  | From | What |
  |---|---|
  | Pages panel | Folder listing, hidden-folder rules, background scan, create page or folder, templates, icons |
  | Workflows | The Checks rule engine and sign-offs |
  | New | Status, link map, bulk properties, move, Translate hand-off |

- **Placement:** like the panels, shared code belongs in Foundation Kit libs (task `1.4.10` in the
  team task list); each site keeps only its sheets and configuration.

## Phases

1. **Console:** tree, list, titles, status, search on loaded pages, Favourites and Recent, New
   page. Read-only. **Built 2026-12-10** (`tools/sites/`), see "Phase 1 as built".
2. **Request publish and Run checks**, Publish for approvers.
3. **Edit properties (bulk).**
4. **Translate hand-off** (draft project, with copy-URLs fallback).
5. **Link map, then Move** with link warnings, redirects and unpublishing the old address.
6. Later: Columns and Cards views, Languages and Access rails, updating links on move, admin Site
   setup area.

## Phase 1 as built (2026-12-10)

Files:

| File | What |
|---|---|
| `tools/sites/sites.html` | The app page |
| `tools/sites/sites.js` | The screen |
| `tools/sites/data.js` | Listing, page details, status and rights |
| `tools/sites/sites.css` | Styles |

It reuses the Pages panel's icons, dialog and templates (`tools/pages/`). Registered on the
sandbox site on 2026-12-10: an `apps` row with title `Sites` and path
`https://da.live/app/mikes-accenture/site-modernization/tools/sites/sites`. It's listed on the
site's Apps page (`da.live/apps#/{org}/{site}`).

What it does:

- **Tree and list** of pages and folders by title. `library`, `fragments` and dot folders are
  hidden, so templates and sheets don't appear among pages. Titles fall back from the `Title`
  metadata to the first heading, then the file name.
- **Status** with the five author-facing states above, plus "Status unavailable" with the reason
  when Edge Delivery can't be reached.
- **Loading:** titles and status load only for rows on screen, 6 calls at a time. Titles are
  cached by the page's last-modified time.
- **The open folder is kept in the address** (`#/blog`), so a reload returns to it. A folder that
  no longer exists falls back to Home.
- **Search** covers titles and paths across the site. The first search reads the remaining titles
  in the background, and the status line says how many are left.
- **Favourites and Recent** are kept per person in the browser.
- **New page and folder** use the Pages panel's dialog. It suggests the open folder, offers the
  site's templates, and never replaces an existing page.
- **Site setup** links to the site's settings in Experience Workspace. It's shown only to people
  who can change them.
- **Pages open in the editor through ordinary links** (`target="_top"`). Full-screen apps can't
  send the editor to another address: the app shell handles `setTitle`, `setHash`, `setPrompt`
  and `showPanel`, but not `setHref`.
- **Connection details** (at the bottom) show what the app could reach: the sign-in, the folder
  listing, the site settings rights, and the first status read. This makes the real-editor
  checks below visible without developer tools.

Tested against a simulated Experience Workspace and admin API:

- Every status.
- Tree, breadcrumbs and the remembered folder.
- Search, including titles not on screen.
- Favourites and Recent.
- New page from a template.
- Admin, author and can't-read-settings views.
- No sign-in.
- Narrow screens.

Not yet run inside the real editor.

### Validations still needed in the real editor

1. **Sign-in token to Edge Delivery.** Connection details should say "status read with your
   sign-in". This is the call the 2026-12-04 checks couldn't make with a real token.
2. **The rights header.** The browser can read `x-da-actions` from the app's origin only if
   Document Authoring exposes it to that origin (Access-Control-Expose-Headers). If Connection
   details says "your rights weren't reported", Site setup stays hidden for everyone, and the
   admin check needs another signal.
3. **Opening pages.** A link with `target="_top"` from the app's frame should open the editor.
   Also check "Create and open", which navigates after the page is saved, a moment after the
   click.
4. **The folder in the address.** `setHash` should update the da.live address, and a reload
   should return to the folder.
5. **Signed-out start.** The app falls back to `aem.live` when the sign-in handshake fails. It
   should then say "Not signed in" rather than look empty.
6. **Large folders and sites.** Check the speed of on-screen loading and of the first search on
   the biggest real folder.
7. **The two panel messages.** With an author account that can't read the site's settings, the
   Checks panel should say so (not "Request Publish isn't set up"), and the Pages panel's "Add
   a page" should explain the missing templates.

## Asks for Adobe

- A **documented way for apps to receive a selection** from the content browser (paths, not
  pasted URLs), so any app (Translate, Bulk, ours) can be started from a selection.
- A **documented Request Publish API**, including several pages in one request.
- A **configurable content browser** (pages-only view, title column), so this needn't be a
  separate app.
- **Move that updates references** across the site, as AEM's move does.

## To verify before building

- ~~That the app can call the Edge Delivery admin API directly from the browser.~~ **Answered
  2026-12-04: yes.**
  - An EW app runs at `https://{ref}--{site}--{org}.preview.da.live` when the person is signed in,
    or `https://{ref}--{site}--{org}.aem.live` otherwise (da-nx `shell.js`).
  - `admin.hlx.page` allows browser calls from both, with the `Authorization` header that carries
    the person's token, for `GET /status` and `POST /preview` (and so `/live`). It does the same
    for any origin.
  - Real responses, errors included, carry `access-control-allow-origin` and expose `x-error`,
    so the app can show why a call failed.
  - EW's own content browser calls `admin.hlx.page/{api}/{org}/{site}/main{path}` straight from
    the browser with the same token an app receives (nx2 `api.js`, `aem.preview` and
    `aem.publish`). With two or more paths it sends one bulk job.
  - The relay in Adobe's Request Publish plugin (`da-etc.adobeaem.workers.dev/cors`) is that
    plugin's choice, not a requirement.
  - Sites on Adobe's newer source platform (content at `api.aem.live`) use a different admin
    address. The app should choose it the way EW's `api.js` does (`isHlx6`).
  - Not yet run: a call with a real person's token from inside the app. That's the first thing
    phase 1 does.
- ~~That reading the site config is restricted to admins.~~ **Answered 2026-12-04: it isn't, by
  design** (aem.live EW "Permissions and security" docs).
  - Authors need read access to the config to use the block library. Adobe's recommended start
    is `CONFIG` read for the whole IMS org and write for an admins group, or
    `/{site}/CONFIG` read for the authors group.
  - Rules covering a whole site (`/{site}/+**` or `/{site}/**`) also cover its config, and anyone
    with the org config can reach every site config.
  - **So the admin view keys on *changing* the config:** Document Authoring returns the caller's
    rights in the `x-da-actions` response header (EW's `daFetch` reads it as
    `resp.permissions`), and the app shows Site setup when the site config's includes `write`.
  - Not yet seen on a live config response (the check was stopped by a safety check that took a
    read for a write). Phase 1 confirms it.
  - **Knock-on for the panels:** the Pages panel (templates) and the Checks panel (finding Request
    Publish) read the site config. People without read access lose those quietly: no Template
    choice, and "Request Publish isn't set up". Adobe's recommended author setup includes the
    access; the Checks panel should still say plainly when it can't read the config.
- That writing a page's source (bulk properties) while someone has it open in the editor doesn't
  lose their edits.
- That the Translate app opens a draft project saved by another app as expected.

## Open questions

- Should Site setup (sheets, library, config) be in this app, or should admins keep using EW's
  content browser for it?
- Is a site-wide link map worth its first-scan cost on large sites, or should references be
  limited to published pages (the search index) at first?
- Should Favourites and Recent follow a person across browsers (stored in DA) or stay per
  browser?
