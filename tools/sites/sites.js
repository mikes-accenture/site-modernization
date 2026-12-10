/*
 * Sites app for Experience Workspace, phase 1: a read-only console. See
 * docs/ew-sites-app-design.md.
 *
 * Pages by title in a folder tree and list, with template, author-friendly status and last
 * change; site-wide search; favorites and recent pages; new pages and folders (the Pages
 * panel's dialog, with templates). Admins also get a link to the site's settings.
 *
 * Register it in the site config's `apps` sheet: title `Sites`, path `/tools/sites/sites`.
 * It then opens at https://da.live/app/{org}/{site}/tools/sites.
 */
/* eslint-disable no-use-before-define -- render functions call each other */
// Served by Experience Workspace at runtime, so the linter can't resolve them.
// eslint-disable-next-line import/no-unresolved
import DA_SDK from 'https://da.live/nx/utils/sdk.js';
// eslint-disable-next-line import/no-unresolved
import { crawl } from 'https://da.live/nx/public/utils/tree.js';
import icon from '../pages/icons.js';
import initCreate from '../pages/create.js';
import {
  isHiddenName, isHiddenPath, listFolder, loadDetails, loadStatus, describeStatus, webPath,
  configRights, createQueue,
} from './data.js';

const EDITOR = 'https://da.live/canvas#';
const SETTINGS = 'https://da.live/config#';
const MAX_RECENT = 8;

const $ = (selector) => document.querySelector(selector);
const ui = {
  site: $('.sites-site'),
  crumbs: $('.sites-crumbs'),
  setup: $('.sites-setup'),
  search: $('.sites-search'),
  refresh: $('.sites-refresh'),
  tree: $('.sites-tree'),
  favorites: $('.sites-favorites'),
  recent: $('.sites-recent'),
  status: $('.sites-status'),
  rows: $('.sites-table tbody'),
  diagnostics: $('.sites-diagnostics'),
};

const state = {
  org: '',
  site: '',
  root: '', // /org/site
  folder: '', // the open folder, as a DA path (/org/site/blog)
  listings: new Map(), // folder path -> { folders, pages } or { error, status }
  expanded: new Set(), // folders open in the tree
  pages: new Map(), // page path -> DA list item, from listings and the scan
  details: new Map(), // page path -> { title, template, author, ... }
  statuses: new Map(), // page path -> loadStatus result
  scan: { folders: new Set(), done: false, cancel: null },
  term: '',
  diagnostics: new Map(), // check -> { ok, text }
};

let sdk;
const queue = createQueue(6);
let observer;

// --- Helpers -----------------------------------------------------------------------------

const relative = (path) => path.slice(state.root.length) || '/';
const editorUrl = (path) => `${EDITOR}/${path.slice(1).replace(/\.html$/, '')}`;
const folderName = (path) => (path === state.root ? 'Home' : path.split('/').pop());
const storageKey = (name) => `sites:${state.root}:${name}`;

function readList(name) {
  try {
    return JSON.parse(localStorage.getItem(storageKey(name))) || [];
  } catch {
    return [];
  }
}

function writeList(name, list) {
  try {
    localStorage.setItem(storageKey(name), JSON.stringify(list));
  } catch { /* storage unavailable: shortcuts last for this visit only */ }
}

// The first version stored favorites under the British spelling. Move them across once.
function moveOldFavorites() {
  try {
    const old = storageKey('favourites');
    const saved = localStorage.getItem(old);
    if (saved && !localStorage.getItem(storageKey('favorites'))) {
      localStorage.setItem(storageKey('favorites'), saved);
    }
    localStorage.removeItem(old);
  } catch { /* storage unavailable: nothing to move */ }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDate(ms) {
  if (!ms) return '—';
  const date = new Date(ms);
  const today = new Date();
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return `Today, ${time}`;
  const sameYear = date.getFullYear() === today.getFullYear();
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

function noteDiagnostic(key, ok, text) {
  state.diagnostics.set(key, { ok, text });
  ui.diagnostics.replaceChildren(...[...state.diagnostics.values()].map((d) => {
    const li = el('li', d.ok ? 'is-ok' : 'is-problem', d.text);
    li.prepend(el('span', 'sites-diag-mark', d.ok ? '✓ ' : '! '));
    return li;
  }));
}

// --- Loading -----------------------------------------------------------------------------

async function loadFolder(path, { force = false } = {}) {
  if (!force && state.listings.has(path)) return state.listings.get(path);
  const listing = await listFolder(sdk.actions.daFetch, path);
  state.listings.set(path, listing);
  if (!listing.error) {
    listing.pages.forEach((page) => state.pages.set(page.path, page));
    listing.folders.forEach((folder) => state.scan.folders.add(folder.path));
    if (path === state.root) noteDiagnostic('list', true, 'Document Authoring: folders and pages can be read.');
  } else if (path === state.root) {
    noteDiagnostic('list', false, `Document Authoring: the site couldn’t be listed (${listing.status}).`);
  }
  return listing;
}

// Titles and status for a page, when its row comes into view.
function loadRow(path) {
  const page = state.pages.get(path);
  if (!page) return;
  if (!state.details.has(path)) {
    state.details.set(path, null);
    queue(() => loadDetails(sdk.actions.daFetch, page)).then((details) => {
      state.details.set(path, details);
      updateRow(path);
      updateShortcutTitle(path, details.title);
    });
  }
  if (!state.statuses.has(path)) {
    state.statuses.set(path, null);
    queue(() => loadStatus(sdk.actions.daFetch, {
      org: state.org, site: state.site, path: webPath(state.root, path),
    })).then((status) => {
      state.statuses.set(path, status);
      noteStatusDiagnostic(status);
      updateRow(path);
    });
  }
}

// The first status answer confirms (or not) that the app can call Edge Delivery's admin API
// with the person's own sign-in, a phase 1 validation in the design doc.
function noteStatusDiagnostic(status) {
  if (state.diagnostics.get('status')?.ok) return;
  if (status.error) {
    noteDiagnostic('status', false, `Edge Delivery: status couldn’t be read (${status.error}${status.message ? `: ${status.message}` : ''}).`);
  } else {
    const rights = status.canPublish ? 'you can publish' : 'you can preview but not publish';
    noteDiagnostic('status', true, `Edge Delivery: status read with your sign-in; ${rights}.`);
  }
}

// Lists the whole site in the background, for search and the New page locations, as the
// Pages panel's scan does.
function startScan() {
  state.scan.cancel?.();
  state.scan = { folders: new Set(state.scan.folders), done: false, cancel: null };
  const { scan } = state;
  const { results, cancelCrawl } = crawl({
    path: state.root,
    throttle: 20,
    callback: (file) => {
      if (!file.name || isHiddenPath(state.root, file.path)) return;
      const parts = file.path.split('/');
      for (let i = 4; i < parts.length; i += 1) scan.folders.add(parts.slice(0, i).join('/'));
      if (file.ext === 'html' && !state.pages.has(file.path)) state.pages.set(file.path, file);
      if (state.term) scheduleSearch();
    },
  });
  scan.cancel = cancelCrawl;
  results.then(() => {
    scan.done = true;
    if (state.term) scheduleSearch();
  });
}

async function checkRights() {
  const { status, actions } = await configRights(sdk.actions.daFetch, state.root);
  const canChange = Array.isArray(actions) && actions.includes('write');
  ui.setup.hidden = !canChange;
  ui.setup.href = `${SETTINGS}/${state.org}/${state.site}/`;
  if (status === 401 || status === 403) {
    noteDiagnostic('config', true, 'Site settings: you can’t read them (not an admin).');
  } else if (!actions) {
    noteDiagnostic('config', false, `Site settings: readable (${status}), but your rights weren’t reported, so Site setup stays hidden.`);
  } else {
    noteDiagnostic('config', true, `Site settings: you can ${canChange ? 'change them (admin), so Site setup is shown' : 'read but not change them'} (${actions.join(', ')}).`);
  }
}

// --- Navigation --------------------------------------------------------------------------

async function goTo(folder, { remember = true } = {}) {
  state.folder = folder;
  state.term = '';
  ui.search.value = '';
  let parent = folder;
  while (parent.length > state.root.length) {
    state.expanded.add(parent);
    parent = parent.slice(0, parent.lastIndexOf('/'));
  }
  if (remember) sdk.actions.setHash?.(`#${relative(folder)}`);
  renderCrumbs();
  ui.status.textContent = 'Loading…';
  await loadFolder(folder);
  // Open the folders above it too, so the tree shows where you are.
  await Promise.all([...state.expanded].map((path) => loadFolder(path)));
  renderTree();
  renderTable();
}

function openPage(path) {
  const title = state.details.get(path)?.title || state.pages.get(path)?.name || relative(path);
  const recent = readList('recent').filter((item) => item.path !== path);
  recent.unshift({ path, title });
  writeList('recent', recent.slice(0, MAX_RECENT));
}

function toggleFavorite(path) {
  const favorites = readList('favorites');
  const at = favorites.findIndex((item) => item.path === path);
  if (at >= 0) favorites.splice(at, 1);
  else {
    const title = state.details.get(path)?.title || state.pages.get(path)?.name || relative(path);
    favorites.push({ path, title });
  }
  writeList('favorites', favorites);
  renderShortcuts();
  updateRow(path);
}

function updateShortcutTitle(path, title) {
  ['favorites', 'recent'].forEach((name) => {
    const list = readList(name);
    const item = list.find((i) => i.path === path);
    if (item && item.title !== title) {
      item.title = title;
      writeList(name, list);
      renderShortcuts();
    }
  });
}

// --- Rendering ---------------------------------------------------------------------------

function renderCrumbs() {
  const parts = relative(state.folder).split('/').filter(Boolean);
  const list = el('ol', 'sites-crumb-list');
  const paths = [state.root, ...parts.map((_, i) => `${state.root}/${parts.slice(0, i + 1).join('/')}`)];
  paths.forEach((path, i) => {
    const li = el('li');
    if (i === paths.length - 1) {
      const current = el('span', 'sites-crumb is-current', folderName(path));
      current.setAttribute('aria-current', 'location');
      li.append(current);
    } else {
      const btn = el('button', 'sites-crumb', folderName(path));
      btn.type = 'button';
      btn.addEventListener('click', () => goTo(path));
      li.append(btn);
    }
    list.append(li);
  });
  ui.crumbs.replaceChildren(list);
}

function treeBranch(path) {
  const ul = el('ul');
  const listing = state.listings.get(path);
  (listing?.folders ?? []).forEach((folder) => {
    const li = el('li');
    const open = state.expanded.has(folder.path);
    const row = el('div', 'sites-tree-row');
    const toggle = el('button', 'sites-tree-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', `${open ? 'Close' : 'Open'} ${folder.name}`);
    toggle.addEventListener('click', async () => {
      if (state.expanded.has(folder.path)) state.expanded.delete(folder.path);
      else {
        state.expanded.add(folder.path);
        await loadFolder(folder.path);
      }
      renderTree();
    });
    const name = el('button', 'sites-tree-folder');
    name.type = 'button';
    name.append(icon('folder'), el('span', '', folder.name));
    if (folder.path === state.folder) name.setAttribute('aria-current', 'true');
    name.addEventListener('click', () => goTo(folder.path));
    row.append(toggle, name);
    li.append(row);
    if (open) li.append(treeBranch(folder.path));
    ul.append(li);
  });
  return ul;
}

function renderTree() {
  const root = el('div', 'sites-tree-row');
  const home = el('button', 'sites-tree-folder');
  home.type = 'button';
  home.append(icon('folder'), el('span', '', 'Home'));
  if (state.folder === state.root) home.setAttribute('aria-current', 'true');
  home.addEventListener('click', () => goTo(state.root));
  root.append(el('span', 'sites-tree-spacer'), home);
  ui.tree.replaceChildren(root, treeBranch(state.root));
}

function shortcut(item) {
  const li = el('li');
  const a = el('a', 'sites-shortcut');
  a.href = editorUrl(item.path);
  a.target = '_top';
  a.title = relative(item.path);
  a.append(icon('page'), el('span', '', item.title));
  a.addEventListener('click', () => openPage(item.path));
  li.append(a);
  return li;
}

function renderShortcuts() {
  const favorites = readList('favorites');
  const recent = readList('recent');
  ui.favorites.replaceChildren(...(favorites.length ? favorites.map(shortcut) : [el('li', 'sites-empty', 'Star a page to keep it here.')]));
  ui.recent.replaceChildren(...(recent.length ? recent.map(shortcut) : [el('li', 'sites-empty', 'Pages you open appear here.')]));
}

function statusCell(path) {
  const td = el('td', 'sites-col-status');
  const page = state.pages.get(path);
  const status = state.statuses.get(path);
  if (status === undefined || status === null) {
    td.append(el('span', 'sites-loading', 'Checking…'));
    return td;
  }
  const { key, label, detail } = describeStatus(page.lastModified, status);
  const chip = el('span', `sites-chip is-${key}`, label);
  td.append(chip);
  if (detail) td.append(el('span', 'sites-sub', detail));
  return td;
}

function pageRow(path, { hint = false } = {}) {
  const page = state.pages.get(path);
  const details = state.details.get(path);
  const tr = el('tr', 'sites-row is-page');
  tr.dataset.path = path;

  const fav = el('td', 'sites-col-fav');
  const starred = readList('favorites').some((item) => item.path === path);
  const star = el('button', 'sites-star', starred ? '★' : '☆');
  star.type = 'button';
  star.setAttribute('aria-pressed', String(starred));
  star.setAttribute('aria-label', `Favorite: ${details?.title || page.name}`);
  star.addEventListener('click', () => toggleFavorite(path));
  fav.append(star);

  const title = el('td', 'sites-col-title');
  const link = el('a', 'sites-title');
  link.href = editorUrl(path);
  link.target = '_top';
  link.append(icon('page'), el('span', '', details?.title || page.name));
  link.addEventListener('click', () => openPage(path));
  // In search results the path is the only clue to where a page lives, so it's emphasised.
  const where = el('span', `sites-sub${hint ? ' is-hint' : ''}`, relative(path).replace(/\.html$/, ''));
  title.append(link, where);

  const template = el('td', 'sites-col-template', details ? (details.template || '—') : '…');
  const modified = el('td', 'sites-col-modified', formatDate(page.lastModified));
  tr.append(fav, title, template, statusCell(path), modified);
  return tr;
}

function folderRow(folder) {
  const tr = el('tr', 'sites-row is-folder');
  const btn = el('button', 'sites-title sites-folder-link');
  btn.type = 'button';
  btn.append(icon('folder'), el('span', '', folder.name));
  btn.addEventListener('click', () => goTo(folder.path));
  const title = el('td', 'sites-col-title');
  title.append(btn);
  tr.append(el('td', 'sites-col-fav'), title, el('td', 'sites-col-template', '—'), el('td', 'sites-col-status', 'Folder'), el('td', 'sites-col-modified', '—'));
  return tr;
}

function updateRow(path) {
  const old = ui.rows.querySelector(`tr[data-path="${CSS.escape(path)}"]`);
  if (!old) return;
  const fresh = pageRow(path, { hint: !!state.term });
  old.replaceWith(fresh);
}

function watchRows() {
  observer?.disconnect();
  observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      loadRow(entry.target.dataset.path);
      observer.unobserve(entry.target);
    });
  }, { rootMargin: '200px' });
  ui.rows.querySelectorAll('tr.is-page').forEach((tr) => observer.observe(tr));
}

function renderTable() {
  if (state.term) {
    renderSearch();
    return;
  }
  const listing = state.listings.get(state.folder);
  if (!listing || listing.error) {
    const denied = listing?.status === 401 || listing?.status === 403;
    ui.status.textContent = denied ? 'You don’t have access to this folder.' : 'This folder couldn’t be loaded.';
    ui.rows.replaceChildren();
    return;
  }
  ui.rows.replaceChildren(
    ...listing.folders.map(folderRow),
    ...listing.pages.map((page) => pageRow(page.path)),
  );
  const { folders, pages } = listing;
  ui.status.textContent = !folders.length && !pages.length
    ? 'This folder has no pages yet. Use New to add one.'
    : `${pages.length} page${pages.length === 1 ? '' : 's'}${folders.length ? `, ${folders.length} folder${folders.length === 1 ? '' : 's'}` : ''} in ${folderName(state.folder)}`;
  watchRows();
}

// Titles are read for rows on screen. Searching needs every page's title, so the first search
// reads the rest in the background, a few at a time (and cached, like any page's details).
let titlesLeft = 0;
function readAllTitles() {
  [...state.pages.values()]
    .filter((page) => !isHiddenPath(state.root, page.path) && !state.details.has(page.path))
    .forEach((page) => {
      state.details.set(page.path, null);
      titlesLeft += 1;
      queue(() => loadDetails(sdk.actions.daFetch, page)).then((details) => {
        state.details.set(page.path, details);
        titlesLeft -= 1;
        if (state.term) scheduleSearch();
      });
    });
}

function renderSearch() {
  readAllTitles();
  const term = state.term.toLowerCase();
  const matches = [...state.pages.values()]
    .filter((page) => !isHiddenPath(state.root, page.path))
    .filter((page) => {
      const title = state.details.get(page.path)?.title || '';
      return title.toLowerCase().includes(term) || relative(page.path).toLowerCase().includes(term);
    })
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  ui.rows.replaceChildren(...matches.map((page) => pageRow(page.path, { hint: true })));
  const found = `${matches.length} page${matches.length === 1 ? '' : 's'} found`;
  let still = '';
  if (!state.scan.done) still = '; still listing the site…';
  else if (titlesLeft) still = `; reading ${titlesLeft} more title${titlesLeft === 1 ? '' : 's'}…`;
  ui.status.textContent = `${found}${still}`;
  watchRows();
}

let searchTimer;
function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderTable, 150);
}

// --- New page / folder (the Pages panel's dialog) ----------------------------------------

function getFolders() {
  const folders = [...state.scan.folders]
    .filter((path) => path.startsWith(`${state.root}/`) && !isHiddenPath(state.root, `${path}/x`))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return [state.root, ...new Set(folders)];
}

async function onCreated({ type, folder, path }, { open }) {
  state.scan.folders.add(type === 'folder' ? path : folder);
  await loadFolder(folder, { force: true });
  if (type === 'page' && open) {
    openPage(path);
    // Opening the editor replaces the app; if the browser blocks it, offer a link instead.
    const opened = window.open(editorUrl(path), '_top');
    if (!opened) ui.status.textContent = 'Page added. Open it from the list.';
  }
  if (folder === state.folder) renderTable();
  renderTree();
  if (type === 'folder') ui.status.textContent = `Folder “${path.split('/').pop()}” added.`;
}

// --- Start -------------------------------------------------------------------------------

(async function init() {
  sdk = await DA_SDK;
  const { context } = sdk;
  state.org = context.org;
  state.site = context.site || context.repo;
  if (!state.org || !state.site) {
    ui.status.textContent = 'Open this app from a site in Experience Workspace.';
    return;
  }
  state.root = `/${state.org}/${state.site}`;
  ui.site.textContent = state.site;
  noteDiagnostic('token', !!sdk.token, sdk.token
    ? 'Signed in: Experience Workspace passed your sign-in to the app.'
    : 'Not signed in: no sign-in was passed to the app, so most reads will fail.');

  ui.search.disabled = false;
  ui.refresh.disabled = false;
  ui.search.addEventListener('input', () => {
    state.term = ui.search.value.trim();
    if (!state.term) renderTable();
    else scheduleSearch();
  });
  ui.refresh.addEventListener('click', async () => {
    state.listings.clear();
    state.statuses.clear();
    state.details.clear();
    startScan();
    await goTo(state.folder, { remember: false });
  });

  initCreate({
    daFetch: sdk.actions.daFetch,
    root: state.root,
    getFolders,
    getDefaultFolder: () => state.folder,
    isHiddenName,
    onCreated,
  });

  moveOldFavorites();
  renderShortcuts();
  checkRights();
  await loadFolder(state.root);
  startScan();

  // Start in the folder from the address (#/blog), when there is one and it still exists.
  const start = (context.hash || '').replace(/^#/, '').replace(/\/$/, '');
  const folder = start && start !== '/' ? `${state.root}${start}` : state.root;
  if (folder !== state.root) {
    const listing = await loadFolder(folder);
    if (listing.error) {
      await goTo(state.root);
      return;
    }
  }
  await goTo(folder, { remember: false });
}());
