/*
 * Pages panel for Experience Workspace: a side panel that lists only the site's pages
 * (documents), leaving out sheets, media and other files. Clicking a page opens it in the
 * editor.
 *
 * Folders load one at a time, as they're opened. A background scan of the whole site then
 * hides folders that hold no pages and powers the filter box. The + button adds a page or
 * a folder (see create.js).
 *
 * Register it in the site config's `library` sheet (title `Pages`, path
 * `/tools/pages/pages.html`), and set the `ew.canvasDefaultPanel` flag to `pages` to open
 * it by default.
 */
// Served by Experience Workspace at runtime, so the linter can't resolve them.
// eslint-disable-next-line import/no-unresolved
import DA_SDK from 'https://da.live/nx/utils/sdk.js';
// eslint-disable-next-line import/no-unresolved
import { crawl } from 'https://da.live/nx/public/utils/tree.js';
import initCreate from './create.js';
import icon from './icons.js';

const DA_ADMIN = 'https://admin.da.live';

// Folders left out, with everything in them. `fragments` matches the Browse panel's
// "Pages" filter. Folders starting with a dot (such as `.trash`) are always left out.
const HIDDEN_FOLDERS = new Set(['fragments']);

const RENDER_DELAY = 150;

const panel = document.querySelector('.pages-panel');
const list = panel.querySelector('.pages-list');
const status = panel.querySelector('.pages-status');
const search = panel.querySelector('.pages-search');
const refresh = panel.querySelector('.pages-refresh');

const state = {
  root: '',
  current: '',
  folders: new Map(), // folder path -> { folders, pages } or { error }
  loading: new Set(),
  expanded: new Set(),
  term: '',
  scan: null, // { pages, folders, foldersWithPages, done, cancel }
  selectedFolder: '', // the folder the author last opened or closed: where new items go
  created: new Set(), // folders added here, shown even while they hold no pages
  focusPath: '', // a row to focus after the next render
};

let actions;
let renderTimer;

const isHiddenName = (name) => !name || name.startsWith('.') || HIDDEN_FOLDERS.has(name);

// True if a path (/org/site/...) is inside a hidden folder.
function isHiddenPath(path) {
  const parts = path.slice(state.root.length + 1).split('/').slice(0, -1);
  return parts.some(isHiddenName);
}

const pageLabel = (item) => item.name.replace(/\.html$/, '');

// /org/site/a/b.html -> org/site/a/b, the editor's hash path.
const hashPath = (path) => path.replace(/\.html$/, '').slice(1);

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });

// The folders a path sits in, below the site root:
// /org/site/a/b/c.html -> /org/site/a, /org/site/a/b
function ancestorFolders(path) {
  const parts = path.split('/');
  const folders = [];
  for (let i = 4; i < parts.length; i += 1) folders.push(parts.slice(0, i).join('/'));
  return folders;
}

const parentFolder = (path) => path.slice(0, path.lastIndexOf('/'));

async function listFolder(path) {
  const folders = [];
  const pages = [];
  let continuation = null;
  do {
    const opts = continuation ? { headers: { 'da-continuation-token': continuation } } : {};
    // eslint-disable-next-line no-await-in-loop
    const resp = await actions.daFetch(`${DA_ADMIN}/list${path}`, opts);
    if (!resp.ok) {
      const denied = resp.status === 401 || resp.status === 403;
      return { error: denied ? 'You don’t have access to this folder.' : 'This folder couldn’t be loaded.' };
    }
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

function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    // eslint-disable-next-line no-use-before-define
    render();
  }, RENDER_DELAY);
}

async function loadFolder(path) {
  if (state.folders.has(path) || state.loading.has(path)) return;
  state.loading.add(path);
  scheduleRender();
  const result = await listFolder(path);
  state.loading.delete(path);
  state.folders.set(path, result);
  scheduleRender();
}

function openPage(item) {
  state.current = item.path;
  const hash = `#/${hashPath(item.path)}`;
  if (actions.setHash) actions.setHash(hash);
  else actions.setHref(`https://da.live/canvas${hash}`);
  scheduleRender();
}

function toggleFolder(path) {
  state.selectedFolder = path;
  if (state.expanded.has(path)) {
    state.expanded.delete(path);
  } else {
    state.expanded.add(path);
    loadFolder(path);
  }
  scheduleRender();
}

// Scans the whole site in the background, so folders without pages can be hidden and
// the filter box can search every page.
function startScan() {
  state.scan?.cancel();
  const scan = {
    pages: [], folders: new Set(), foldersWithPages: new Set(), done: false,
  };
  const { results, cancelCrawl } = crawl({
    path: state.root,
    throttle: 20,
    callback: (file) => {
      if (!file.name || isHiddenPath(file.path)) return;
      // Folders holding any file can be picked as a location for new items.
      ancestorFolders(file.path).forEach((folder) => scan.folders.add(folder));
      if (file.ext !== 'html') return;
      scan.pages.push(file);
      ancestorFolders(file.path).forEach((folder) => scan.foldersWithPages.add(folder));
      scheduleRender();
    },
  });
  scan.cancel = cancelCrawl;
  results.then(() => {
    if (state.scan !== scan) return;
    scan.done = true;
    scheduleRender();
  });
  state.scan = scan;
}

// A row: an optional folder or page icon, then its name.
function button(className, text, onClick, iconName) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  if (iconName) btn.append(icon(iconName));
  const label = document.createElement('span');
  label.className = 'pages-label';
  label.textContent = text;
  btn.append(label);
  btn.addEventListener('click', onClick);
  return btn;
}

function pageRow(item, hint) {
  const li = document.createElement('li');
  const btn = button('pages-item pages-page', pageLabel(item), () => openPage(item), 'page');
  btn.dataset.path = item.path;
  btn.title = item.path.slice(state.root.length) || '/';
  if (item.path === state.current) {
    btn.classList.add('is-current');
    btn.setAttribute('aria-current', 'page');
  }
  if (hint) {
    const small = document.createElement('span');
    small.className = 'pages-hint';
    small.textContent = hint;
    btn.append(small);
  }
  li.append(btn);
  return li;
}

function note(text) {
  const li = document.createElement('li');
  li.className = 'pages-note';
  li.textContent = text;
  return li;
}

// Once the scan is done, folders it found no pages in are hidden, except ones added here.
const folderHasPages = (path) => !state.scan?.done
  || state.scan.foldersWithPages.has(path)
  || state.created.has(path);

function folderList(path) {
  const ul = document.createElement('ul');
  const entry = state.folders.get(path);
  if (!entry) {
    // An open folder that hasn't been listed yet, such as one just added: list it now.
    loadFolder(path);
    ul.append(note('Loading…'));
    return ul;
  }
  if (entry.error) {
    ul.append(note(entry.error));
    return ul;
  }
  entry.folders.filter((folder) => folderHasPages(folder.path)).forEach((folder) => {
    const li = document.createElement('li');
    const open = state.expanded.has(folder.path);
    const btn = button('pages-item pages-folder', folder.name, () => toggleFolder(folder.path), 'folder');
    btn.dataset.path = folder.path;
    btn.setAttribute('aria-expanded', String(open));
    li.append(btn);
    if (open) li.append(folderList(folder.path));
    ul.append(li);
  });
  entry.pages.forEach((page) => ul.append(pageRow(page)));
  if (!ul.children.length) ul.append(note('No pages'));
  return ul;
}

function searchList() {
  const ul = document.createElement('ul');
  const term = state.term.toLowerCase();
  const matches = (state.scan?.pages ?? [])
    .filter((page) => page.path.slice(state.root.length).toLowerCase().includes(term))
    .sort((a, b) => a.path.localeCompare(b.path));
  matches.forEach((page) => {
    const parent = page.path.slice(state.root.length).split('/').slice(0, -1).join('/');
    ul.append(pageRow(page, parent || '/'));
  });
  const scanning = !state.scan?.done;
  if (!matches.length && !scanning) ul.append(note(`No pages match “${state.term}”.`));
  let text = `${matches.length} page${matches.length === 1 ? '' : 's'} found`;
  if (scanning) text = `Searching… ${text}`;
  status.textContent = text;
  return ul;
}

function render() {
  clearTimeout(renderTimer);
  renderTimer = null;
  // Keep keyboard focus on the same row across re-renders, or move it to a new item.
  const focused = state.focusPath || document.activeElement?.dataset?.path;

  const rootEntry = state.folders.get(state.root);
  let content;
  if (state.term) {
    content = searchList();
  } else if (rootEntry?.error) {
    status.textContent = rootEntry.error;
    content = document.createElement('ul');
  } else {
    content = folderList(state.root);
    status.textContent = rootEntry && !state.scan?.done ? 'Checking folders for pages…' : '';
  }
  content.classList.add('pages-tree');
  list.replaceChildren(content);

  const row = focused && list.querySelector(`[data-path="${CSS.escape(focused)}"]`);
  if (row) {
    row.focus();
    // A new item keeps its claim on focus until its folder has reloaded and it's shown.
    state.focusPath = '';
  }
}

async function load() {
  state.folders.clear();
  state.loading.clear();
  startScan();
  // Open the folders down to the current page, like the Browse panel does.
  const parts = state.current.slice(state.root.length + 1).split('/').slice(0, -1);
  const ancestors = parts.map((_, i) => `${state.root}/${parts.slice(0, i + 1).join('/')}`);
  ancestors.forEach((path) => state.expanded.add(path));
  // On a refresh, folders the author already opened reload too.
  const toLoad = new Set([state.root, ...state.expanded]);
  await Promise.all([...toLoad].map((path) => loadFolder(path)));
  render();
}

// Locations offered for a new item: the root, then every folder the panel knows of.
function getFolders() {
  const folders = new Set([...(state.scan?.folders ?? []), ...state.created]);
  state.folders.forEach((entry, path) => {
    if (entry.error) return;
    if (path !== state.root) folders.add(path);
    entry.folders.forEach((folder) => folders.add(folder.path));
  });
  const sorted = [...folders]
    .filter((path) => path.startsWith(`${state.root}/`) && !isHiddenPath(`${path}/x`))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return [state.root, ...sorted];
}

// New items go in the folder the author last opened, else beside the current page.
function getDefaultFolder() {
  if (state.selectedFolder) return state.selectedFolder;
  return state.current ? parentFolder(state.current) : state.root;
}

function onCreated({ type, folder, path }, { open }) {
  // Show the new item: open the folders down to it and reload the folder it went in.
  [...ancestorFolders(`${folder}/x`), folder].forEach((ancestor) => {
    if (ancestor !== state.root) state.expanded.add(ancestor);
  });
  if (type === 'folder') {
    state.created.add(path);
    state.scan?.folders.add(path);
    state.expanded.add(path);
    state.selectedFolder = path;
  } else {
    const item = { path, name: path.split('/').pop().replace(/\.html$/, ''), ext: 'html' };
    state.scan?.pages.push(item);
    ancestorFolders(path).forEach((ancestor) => state.scan?.foldersWithPages.add(ancestor));
    if (open) openPage(item);
  }
  state.term = '';
  search.value = '';
  state.focusPath = path;
  state.folders.delete(folder);
  loadFolder(folder);
  render();
}

(async function init() {
  const { context, actions: sdkActions } = await DA_SDK;
  actions = sdkActions;
  const site = context.site || context.repo;
  if (!context.org || !site) {
    status.textContent = 'Open a page in Experience Workspace to see its site’s pages.';
    return;
  }
  state.root = `/${context.org}/${site}`;
  const path = context.path && context.path !== '/' ? context.path : '';
  if (path) state.current = `${state.root}${path.replace(/\.html$/, '')}.html`;

  search.disabled = false;
  refresh.disabled = false;
  search.addEventListener('input', () => {
    state.term = search.value.trim();
    render();
  });
  const { resetTemplates } = initCreate({
    daFetch: actions.daFetch,
    root: state.root,
    getFolders,
    getDefaultFolder,
    isHiddenName,
    onCreated,
  });
  // Refresh re-reads the templates too, so newly added ones show up.
  refresh.addEventListener('click', () => {
    resetTemplates();
    load();
  });

  await load();
}());
