/*
 * Site templates for the Pages panel's "Add a page" dialog, found the way Experience
 * Workspace's own Templates panel finds them: the `Templates` row of the `library` sheet in
 * the site (or org) config points at a templates sheet, whose rows name each template
 * (`key`) and link to its document (`value`). Everything is read from Document Authoring,
 * so templates work before they are published.
 */

const DA_ADMIN = 'https://admin.da.live';

// Turns a library link (a site path, content.da.live, aem.page/aem.live or admin source URL)
// into a Document Authoring source path, /org/site/path.ext.
export function toSourcePath(input, { org, site, ext }) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const value = input.trim();
  let path;
  if (value.startsWith('/')) {
    path = `/${org}/${site}${value}`;
  } else {
    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    const aem = url.hostname.match(/^[a-z0-9-]+--([a-z0-9-]+)--([a-z0-9-]+)\.(?:aem|hlx)\.(?:page|live)$/i);
    if (url.hostname === 'content.da.live') path = url.pathname;
    else if (url.hostname === 'admin.da.live' && url.pathname.startsWith('/source/')) path = url.pathname.slice('/source'.length);
    else if (aem) path = `/${aem[2]}/${aem[1]}${url.pathname}`;
    else return null;
  }
  path = path.replace(/\.plain\.html$/i, '.html').replace(/\/$/, '');
  if (!/\.[^/]+$/.test(path)) path += `.${ext}`;
  return path;
}

// The first sheet of a single- or multi-sheet JSON.
function firstSheet(json) {
  if (Array.isArray(json?.data)) return json.data;
  const name = json?.[':names']?.[0];
  return Array.isArray(json?.[name]?.data) ? json[name].data : [];
}

function libraryRows(config) {
  if (Array.isArray(config?.library?.data)) return config.library.data;
  return config?.[':sheetname'] === 'library' ? firstSheet(config) : [];
}

async function getJson(daFetch, url) {
  try {
    const resp = await daFetch(url);
    return resp.ok ? await resp.json() : null;
  } catch {
    return null;
  }
}

async function readConfig(daFetch, url) {
  try {
    const resp = await daFetch(url);
    return { status: resp.status, config: resp.ok ? await resp.json() : null };
  } catch {
    return { status: 0, config: null };
  }
}

/**
 * The site's templates, in sheet order: [{ name, source }], where source is a DA source path.
 * Empty when the site has none set up, or they can't be read. When the person can't read the
 * site's settings at all, the list also has `unreadable: true`, so the caller can say why.
 */
export async function loadTemplates({ daFetch, org, site }) {
  // The site config wins over the org config, as in Experience Workspace.
  const reads = await Promise.all([
    readConfig(daFetch, `${DA_ADMIN}/config/${org}/${site}/`),
    readConfig(daFetch, `${DA_ADMIN}/config/${org}/`),
  ]);
  const row = reads.map(({ config }) => config).flatMap(libraryRows)
    .find((r) => r.title?.trim().toLowerCase() === 'templates' && r.path);
  if (!row) {
    const none = [];
    if (reads[0].status === 401 || reads[0].status === 403) none.unreadable = true;
    return none;
  }

  const sheets = await Promise.all(row.path.split(',').map((link) => {
    const path = toSourcePath(link, { org, site, ext: 'json' });
    return path ? getJson(daFetch, `${DA_ADMIN}/source${path}`) : null;
  }));

  const seen = new Set();
  return sheets.filter(Boolean).flatMap(firstSheet).reduce((templates, item) => {
    const name = (item.key ?? item.name ?? '').trim();
    const source = toSourcePath(item.value, { org, site, ext: 'html' });
    if (!name || !source || seen.has(source)) return templates;
    seen.add(source);
    templates.push({ name, source });
    return templates;
  }, []);
}

/**
 * A template document's HTML, ready to save as a new page. Like the Templates panel, a
 * `template-metadata` block becomes the new page's `metadata` block.
 */
export async function loadTemplateHtml(daFetch, source) {
  const resp = await daFetch(`${DA_ADMIN}/source${source}`);
  if (!resp.ok) return null;
  const html = await resp.text();
  if (!html.includes('<main')) return null;
  return html.replace('class="template-metadata"', 'class="metadata"');
}
