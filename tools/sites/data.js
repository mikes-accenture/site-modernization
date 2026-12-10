/*
 * Data for the Sites app (phase 1, read-only). See docs/ew-sites-app-design.md.
 *
 * - Folders and pages from Document Authoring's folder listing, with the Pages panel's rules
 *   (pages only; fragments and dot folders hidden).
 * - Each page's title, template and author from its saved metadata block.
 * - Each page's preview and live status, and whether the person can publish it, from the Edge
 *   Delivery admin API, called directly from the app (verified 2026-12-04).
 * Everything is read with the signed-in person's own rights, through the App SDK's daFetch.
 */

const DA_ADMIN = 'https://admin.da.live';
const AEM_ADMIN = 'https://admin.hlx.page';
const REF = 'main';

// Folders left out, as in the Pages panel. `library` holds templates and sheets, which live in
// Site setup for admins rather than among the pages.
const HIDDEN_FOLDERS = new Set(['fragments', 'library']);

export const isHiddenName = (name) => !name || name.startsWith('.') || HIDDEN_FOLDERS.has(name);

/** True if a path (/org/site/...) is inside a hidden folder. */
export function isHiddenPath(root, path) {
  return path.slice(root.length + 1).split('/').slice(0, -1).some(isHiddenName);
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** A folder's subfolders and pages: { folders, pages } or { error, status }. */
export async function listFolder(daFetch, path) {
  const folders = [];
  const pages = [];
  let continuation = null;
  do {
    const opts = continuation ? { headers: { 'da-continuation-token': continuation } } : {};
    // eslint-disable-next-line no-await-in-loop
    const resp = await daFetch(`${DA_ADMIN}/list${path}`, opts);
    if (!resp.ok) return { error: true, status: resp.status };
    // eslint-disable-next-line no-await-in-loop
    const items = await resp.json();
    items.forEach((item) => {
      if (!item.ext) {
        if (!isHiddenName(item.name)) folders.push(item);
      } else if (item.ext === 'html' && item.name) {
        pages.push(item);
      }
    });
    continuation = resp.headers.get('da-continuation-token');
  } while (continuation);
  return { folders: folders.sort(byName), pages: pages.sort(byName) };
}

// --- Page details ------------------------------------------------------------------------

const metadataKey = (key) => key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Reads title, template, author and description from a saved page's HTML. */
export function readDetails(html, fileName) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  const metadata = new Map();
  doc.querySelectorAll('.metadata').forEach((block) => {
    [...block.children].forEach((row) => {
      const [key, value] = row.children;
      const name = metadataKey(key?.textContent ?? '');
      if (name) metadata.set(name, value?.textContent.trim() ?? '');
    });
  });
  const heading = doc.querySelector('main h1, main h2')?.textContent.trim();
  return {
    title: metadata.get('title') || heading || fileName,
    template: metadata.get('template') || '',
    author: metadata.get('author') || '',
    description: metadata.get('description') || '',
  };
}

// Page details only change when the page is saved, so they're cached by last-modified.
const DETAILS_CACHE = 'sites-details';

function cached(key) {
  try {
    return JSON.parse(sessionStorage.getItem(`${DETAILS_CACHE}:${key}`));
  } catch {
    return null;
  }
}

function cache(key, value) {
  try {
    sessionStorage.setItem(`${DETAILS_CACHE}:${key}`, JSON.stringify(value));
  } catch { /* storage full or unavailable: just don't cache */ }
}

/** A page's details from its saved source, cached by its last-modified time. */
export async function loadDetails(daFetch, page) {
  const key = `${page.path}:${page.lastModified}`;
  const hit = cached(key);
  if (hit) return hit;
  const resp = await daFetch(`${DA_ADMIN}/source${page.path}`);
  if (!resp.ok) {
    return {
      title: page.name, template: '', author: '', error: resp.status,
    };
  }
  const details = readDetails(await resp.text(), page.name);
  cache(key, details);
  return details;
}

// --- Status ------------------------------------------------------------------------------

/** /org/site/blog/post.html -> /blog/post, the path Edge Delivery uses for the page. */
export const webPath = (root, path) => path.slice(root.length).replace(/\.html$/, '');

/** A page's preview and live state from the Edge Delivery admin API. */
export async function loadStatus(daFetch, { org, site, path }) {
  const resp = await daFetch(`${AEM_ADMIN}/status/${org}/${site}/${REF}${path}`);
  if (!resp.ok) return { error: resp.status, message: resp.headers.get('x-error') || '' };
  const json = await resp.json();
  const part = (name) => ({
    exists: json[name]?.status === 200,
    sourceLastModified: Date.parse(json[name]?.sourceLastModified || '') || 0,
    lastModified: Date.parse(json[name]?.lastModified || '') || 0,
  });
  return {
    preview: part('preview'),
    live: part('live'),
    canPublish: (json.live?.permissions || []).includes('write'),
    canPreview: (json.preview?.permissions || []).includes('write'),
  };
}

// Folder listings give milliseconds; Edge Delivery gives whole seconds.
const seconds = (ms) => Math.floor(ms / 1000);

/**
 * The author-facing status of a page, from its saved time (DA listing) and its Edge Delivery
 * status. See "Status" in docs/ew-sites-app-design.md.
 * @returns {{ key, label, detail }}
 */
export function describeStatus(savedMs, status) {
  if (!status || status.error) {
    return { key: 'unknown', label: 'Status unavailable', detail: status?.message || '' };
  }
  const { preview, live } = status;
  const saved = seconds(savedMs);
  const draft = !preview.exists || saved > seconds(preview.sourceLastModified);
  if (!preview.exists && !live.exists) return { key: 'never', label: 'Never published', detail: 'Not previewed yet' };
  if (draft && !preview.exists) return { key: 'draft', label: 'Draft changes', detail: 'Not previewed since they were made' };
  if (draft) {
    return {
      key: 'draft',
      label: 'Draft changes',
      detail: live.exists ? 'Saved after the last preview; the live page is older' : 'Saved after the last preview',
    };
  }
  if (!live.exists) return { key: 'previewed', label: 'Previewed', detail: 'Not published yet' };
  if (seconds(preview.sourceLastModified) > seconds(live.sourceLastModified)) {
    return { key: 'newer-preview', label: 'Live, newer preview waiting', detail: 'Previewed changes aren’t published yet' };
  }
  return { key: 'live', label: 'Live', detail: 'Up to date' };
}

// --- Rights ------------------------------------------------------------------------------

/**
 * What the person may do with the site's configuration, from Document Authoring's
 * `x-da-actions` response header (the SDK's daFetch reads it as `resp.permissions`).
 * Being able to *read* the config isn't a sign of an admin: authors need read access for the
 * block library. Changing it is.
 * @returns {Promise<{ status, actions: string[] | null }>}
 */
export async function configRights(daFetch, root) {
  try {
    const resp = await daFetch(`${DA_ADMIN}/config${root}/`);
    return { status: resp.status, actions: resp.permissions ?? null };
  } catch {
    return { status: 0, actions: null };
  }
}

// --- A small queue, so visible rows load a few at a time ---------------------------------

export function createQueue(concurrency = 6) {
  const waiting = [];
  let active = 0;
  const next = () => {
    if (active >= concurrency || !waiting.length) return;
    const { task, resolve, reject } = waiting.shift();
    active += 1;
    task().then(resolve, reject).finally(() => {
      active -= 1;
      next();
    });
  };
  return (task) => new Promise((resolve, reject) => {
    waiting.push({ task, resolve, reject });
    next();
  });
}
