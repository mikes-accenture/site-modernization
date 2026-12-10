/*
 * The Pages panel's create button: a menu with "Add a page" and "Add a folder", then a
 * small dialog for the name and location. Pages and folders are created the way the
 * Experience Workspace Browse panel creates them, through the Document Authoring source API.
 * An existing page or folder is never replaced: the name is checked against the folder
 * first. A new page starts from one of the site's templates (see templates.js), or empty.
 */
import { loadTemplates, loadTemplateHtml } from './templates.js';
import icon from './icons.js';

const DA_ADMIN = 'https://admin.da.live';

// What the Browse panel saves for a new page.
const EMPTY_DOC = '<body><header></header><main><div></div></main><footer></footer></body>';

const COPY = {
  page: {
    title: 'Add a page',
    placeholder: 'page-name',
    exists: 'A page with this name is already in this folder.',
    failed: 'The page couldn’t be created. Try again.',
    templateFailed: 'This template couldn’t be loaded, so no page was created. Try another template.',
  },
  folder: {
    title: 'Add a folder',
    placeholder: 'folder-name',
    exists: 'A folder with this name is already here.',
    failed: 'The folder couldn’t be created. Try again.',
  },
};

// Same rules as Experience Workspace: lowercase letters, numbers and single dashes.
export function sanitizeName(value, { trimTrailing = false } = {}) {
  let name = value.replaceAll(/[^a-zA-Z0-9]/g, '-').replaceAll(/-+/g, '-').toLowerCase();
  if (trimTrailing) name = name.replace(/-+$/, '');
  return name;
}

// Every item in a folder, sheets and other files included, for the name check.
async function listAll(daFetch, folder) {
  const items = [];
  let continuation = null;
  do {
    const opts = continuation ? { headers: { 'da-continuation-token': continuation } } : {};
    // eslint-disable-next-line no-await-in-loop
    const resp = await daFetch(`${DA_ADMIN}/list${folder}`, opts);
    if (!resp.ok) return { status: resp.status };
    // eslint-disable-next-line no-await-in-loop
    items.push(...await resp.json());
    continuation = resp.headers.get('da-continuation-token');
  } while (continuation);
  return { items };
}

function isTaken(items, type, name) {
  return items.some((item) => {
    const itemName = (item.name || '').replace(/\.html$/, '');
    if (type === 'folder') return !item.ext && itemName === name;
    return item.ext === 'html' && itemName === name;
  });
}

function createItem(daFetch, type, folder, name, html = EMPTY_DOC) {
  if (type === 'folder') {
    return daFetch(`${DA_ADMIN}/source${folder}/${name}/`, { method: 'POST' });
  }
  const body = new FormData();
  body.append('data', new Blob([html], { type: 'text/html' }));
  return daFetch(`${DA_ADMIN}/source${folder}/${name}.html`, { method: 'POST', body });
}

/**
 * Wires up the create button, its menu and the dialog.
 * @param {object} opts
 * @param {Function} opts.daFetch The App SDK's authenticated fetch
 * @param {string} opts.root The site root, /org/site
 * @param {Function} opts.getFolders Folder paths the author can pick, root first
 * @param {Function} opts.getDefaultFolder The folder to suggest
 * @param {Function} opts.isHiddenName True for folder names the panel hides
 * @param {Function} opts.onCreated Called with ({ type, folder, name, path }, { open })
 * @returns {{ resetTemplates: Function }} Call resetTemplates to re-read the templates
 */
export default function initCreate({
  daFetch, root, getFolders, getDefaultFolder, isHiddenName, onCreated,
}) {
  const [, org, site] = root.split('/');
  const wrap = document.querySelector('.pages-create');
  const toggle = wrap.querySelector('.pages-create-btn');
  const menu = wrap.querySelector('.pages-menu');
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  // The same icons as the list, so "Add a page" and "Add a folder" read at a glance.
  items.forEach((item) => item.prepend(icon(item.dataset.type)));
  const dialog = document.querySelector('.pages-dialog');
  const form = dialog.querySelector('form');
  const title = dialog.querySelector('.pages-dialog-title');
  const { location, name: nameInput } = form.elements;
  const preview = dialog.querySelector('.pages-dialog-path');
  const error = dialog.querySelector('.pages-dialog-error');
  const cancel = dialog.querySelector('.pages-cancel');
  const create = dialog.querySelector('.pages-submit');
  const createOpen = dialog.querySelector('.pages-submit-open');
  const templateField = dialog.querySelector('.pages-template-field');
  const templateSelect = form.elements.template;
  const templateNote = dialog.querySelector('.pages-template-note');

  let type = 'page';
  let busy = false;
  let templates; // a promise of [{ name, source }], read once, on the first "Add a page"
  let templatesLoading = false;
  let lastTemplate; // the template last used here, suggested next time ('' is a blank page)
  // After a cancel, focus goes back to the + button; after a create, to the new item.
  let returnFocus = true;

  const relative = (path) => path.slice(root.length) || '/';

  function closeMenu({ focus = false } = {}) {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (focus) toggle.focus();
  }

  function openMenu() {
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    items[0].focus();
  }

  function showError(text) {
    error.textContent = text || '';
    error.hidden = !text;
  }

  function update() {
    const name = sanitizeName(nameInput.value, { trimTrailing: true });
    const folder = location.value;
    const where = folder === root ? '' : relative(folder);
    const template = type === 'page' && !templateField.hidden && templateSelect.value
      ? templateSelect.selectedOptions[0]?.textContent : '';
    let text = name ? `Will be created as ${where}/${name}${type === 'folder' ? '/' : ''}` : '';
    if (text && template) text += `, from the “${template}” template`;
    preview.textContent = text;
    // Wait for the templates, so Enter can't create a blank page before they're listed.
    const waiting = type === 'page' && templatesLoading;
    create.disabled = busy || waiting || !name;
    createOpen.disabled = busy || waiting || !name;
    cancel.disabled = busy;
    location.disabled = busy;
    nameInput.disabled = busy;
    templateSelect.disabled = busy || waiting;
  }

  function option(value, text, selected = false) {
    const el = document.createElement('option');
    el.value = value;
    el.textContent = text;
    el.selected = selected;
    return el;
  }

  // Lists the site's templates, with "Blank page" last. Suggests the template used last,
  // else the first one. The field stays hidden when the site has no templates.
  async function showTemplates() {
    templates ??= loadTemplates({ daFetch, org, site });
    templatesLoading = true;
    templateField.hidden = false;
    templateSelect.replaceChildren(option('', 'Loading templates…', true));
    update();
    const list = await templates;
    templatesLoading = false;
    if (type !== 'page' || !dialog.open) return;
    if (!list.length) {
      templateField.hidden = true;
      // Say why there's no choice when it's a permission, not an empty library.
      if (list.unreadable && templateNote) {
        templateNote.textContent = 'Templates aren’t available: you can’t read this site’s settings, so new pages start blank. Ask your site admin for read access to the site configuration.';
        templateNote.hidden = false;
      }
    } else {
      const known = lastTemplate === '' || list.some((t) => t.source === lastTemplate);
      const suggested = known ? lastTemplate : list[0].source;
      templateSelect.replaceChildren(
        ...list.map((t) => option(t.source, t.name, t.source === suggested)),
        option('', 'Blank page', suggested === ''),
      );
    }
    update();
  }

  function openDialog(newType) {
    type = newType;
    title.textContent = COPY[type].title;
    nameInput.placeholder = COPY[type].placeholder;
    nameInput.value = '';
    showError('');
    // A folder can't be opened in the editor, so it gets a single, primary Create button.
    createOpen.hidden = type === 'folder';
    create.classList.toggle('pages-btn-primary', type === 'folder');

    const suggested = getDefaultFolder();
    location.replaceChildren(...getFolders().map(
      (path) => option(path, relative(path), path === suggested),
    ));
    templateField.hidden = true;
    if (templateNote) templateNote.hidden = true;
    update();
    dialog.showModal();
    nameInput.focus();
    if (type === 'page') showTemplates();
  }

  async function submit(open) {
    const name = sanitizeName(nameInput.value, { trimTrailing: true });
    const folder = location.value;
    if (!name || busy) return;
    if (type === 'folder' && isHiddenName(name)) {
      showError(`This panel hides folders named “${name}”. Choose another name.`);
      return;
    }
    busy = true;
    showError('');
    update();
    try {
      const listing = await listAll(daFetch, folder);
      if (!listing.items) {
        const denied = listing.status === 401 || listing.status === 403;
        showError(denied ? 'You don’t have access to this folder.' : COPY[type].failed);
        return;
      }
      if (isTaken(listing.items, type, name)) {
        showError(COPY[type].exists);
        return;
      }
      // Load the template first: if it can't be read, nothing is created.
      const template = type === 'page' && !templateField.hidden ? templateSelect.value : '';
      let html;
      if (template) {
        html = await loadTemplateHtml(daFetch, template);
        if (!html) {
          showError(COPY.page.templateFailed);
          return;
        }
      }
      const resp = await createItem(daFetch, type, folder, name, html);
      if (!resp.ok) {
        const denied = resp.status === 401 || resp.status === 403;
        showError(denied ? 'You don’t have permission to add items to this folder.' : COPY[type].failed);
        return;
      }
      if (type === 'page' && !templateField.hidden) lastTemplate = template;
      returnFocus = false;
      dialog.close();
      const path = type === 'folder' ? `${folder}/${name}` : `${folder}/${name}.html`;
      onCreated({
        type, folder, name, path,
      }, { open });
    } finally {
      busy = false;
      update();
    }
  }

  toggle.disabled = false;
  toggle.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
  items.forEach((item, i) => {
    item.addEventListener('click', () => {
      closeMenu();
      openDialog(item.dataset.type);
    });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[next].focus();
      }
    });
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu({ focus: true });
    if (e.key === 'Tab') closeMenu();
  });
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !wrap.contains(e.target)) closeMenu();
  });

  nameInput.addEventListener('input', () => {
    const { selectionStart } = nameInput;
    const clean = sanitizeName(nameInput.value);
    if (clean !== nameInput.value) {
      nameInput.value = clean;
      nameInput.setSelectionRange(selectionStart, selectionStart);
    }
    showError('');
    update();
  });
  location.addEventListener('change', () => {
    showError('');
    update();
  });
  templateSelect.addEventListener('change', () => {
    showError('');
    update();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit(type === 'page' && e.submitter === createOpen);
  });
  // Enter in the name field runs the primary action: create and open a page, or create a
  // folder. (The browser would otherwise use the first button, plain Create.)
  nameInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    submit(type === 'page');
  });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (returnFocus) toggle.focus();
    returnFocus = true;
  });

  return {
    resetTemplates() { templates = undefined; },
  };
}
