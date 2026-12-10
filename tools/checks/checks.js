/*
 * Checks panel for Experience Workspace (proof of concept). See docs/ew-workflows-design.md.
 *
 * Reads the site's workflows from /library/workflows, checks the page being edited as the
 * author types, shows each step's result, collects sign-offs for manual steps, and ends with a
 * Request publish step that hands the page to Adobe's Request Publish when the workflow allows.
 *
 * Register it in the site config's `library` sheet: title `Checks`, path
 * `/tools/checks/checks.html`.
 */
// Served by Experience Workspace at runtime, so the linter can't resolve it.
// eslint-disable-next-line import/no-unresolved
import DA_SDK from 'https://da.live/nx/utils/sdk.js';
import {
  parseWorkflows, readPage, runWorkflow, workflowApplies, summarize,
} from '../workflows/rules.js';
import {
  loadSignoffs, recordSignoff, getPageVersion, getSignerEmail,
} from '../workflows/signoffs.js';

const DA_ADMIN = 'https://admin.da.live';
const WORKFLOWS_PATH = '/library/workflows.json';
// Adobe's Request Publish plugin, as its setup app installs it in the `library` sheet. The
// panel is found by this path, and named from the row's title the way Experience Workspace
// names library panels. A request-publish step can name a panel in its target column instead.
const REQUEST_PLUGIN_PATH = '/tools/plugins/request-for-publish/';
const RUN_DELAY = 300;
const VERSION_DELAY = 3000;

const $ = (selector) => document.querySelector(selector);
const ui = {
  workflow: $('.checks-workflow'),
  refresh: $('.checks-refresh'),
  status: $('.checks-status'),
  problems: $('.checks-problems'),
  steps: $('.checks-steps'),
  request: $('.checks-request'),
  reason: $('.checks-request-reason'),
  requestBtn: $('.checks-request-btn'),
  summary: $('.checks-summary'),
  summaryText: $('#checks-summary-text'),
};

const ICONS = {
  pass: ['✓', 'Passed'],
  failed: ['✗', 'Failed'],
  allowed: ['!', 'Failed, allowed'],
  stopped: ['■', 'Stopped here'],
  skipped: ['–', 'Not run yet'],
  waiting: ['○', 'Waiting'],
};

const state = {
  root: '',
  pagePath: '',
  html: null, // the editor's live copy of the page (it has no metadata block)
  savedHtml: '', // the page as last saved in Document Authoring, for its metadata
  workflows: [],
  selected: '',
  pageVersion: '',
  signoffs: new Map(), // workflow name -> Map(step -> sign-off)
  signer: null,
  busy: new Set(), // steps being signed off
  errors: new Map(), // step -> message
  result: null,
  requestPanel: '', // the Request Publish panel's name, '' when it isn't installed
  configUnreadable: false, // true when the person can't read the site's settings
};

let sdk;
let runTimer;
let versionTimer;

const pageSource = () => `${state.root}${state.pagePath}.html`;
const aiKey = () => `checks-ai:${state.root}${state.pagePath}`;

function aiOpened() {
  try {
    const opened = JSON.parse(sessionStorage.getItem(aiKey()) || '{}');
    return new Set(Object.keys(opened).filter((step) => opened[step] === state.pageVersion));
  } catch {
    return new Set();
  }
}

function markAiOpened(step) {
  try {
    const opened = JSON.parse(sessionStorage.getItem(aiKey()) || '{}');
    opened[step] = state.pageVersion;
    sessionStorage.setItem(aiKey(), JSON.stringify(opened));
  } catch { /* session storage unavailable: the step stays "not run" */ }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, onClick, className = 'checks-btn') {
  const btn = el('button', className, text);
  btn.type = 'button';
  btn.addEventListener('click', onClick);
  return btn;
}

const currentWorkflow = () => state.workflows.find((w) => w.name === state.selected);

// --- Actions -----------------------------------------------------------------------------

async function refreshSignoffs(workflow) {
  const roles = workflow.steps.filter((s) => s.check === 'manual').map((s) => s.role);
  if (!roles.length) return;
  const signoffs = await loadSignoffs(sdk.actions.daFetch, {
    root: state.root, pagePath: state.pagePath, workflow: workflow.name, roles,
  });
  state.signoffs.set(workflow.name, signoffs);
}

async function signOff(step, { undo = false } = {}) {
  const workflow = currentWorkflow();
  state.busy.add(step.step);
  state.errors.delete(step.step);
  // eslint-disable-next-line no-use-before-define
  render();
  try {
    state.signer ??= await getSignerEmail(sdk.token);
    if (!state.signer) throw new Error('Your Adobe profile couldn’t be read. Sign in again and retry.');
    state.pageVersion = await getPageVersion(sdk.actions.daFetch, pageSource());
    const saved = await recordSignoff(sdk.actions.daFetch, {
      root: state.root,
      pagePath: state.pagePath,
      role: step.role,
      workflow: workflow.name,
      step: step.step,
      by: state.signer,
      version: state.pageVersion,
      undone: undo,
    });
    if (!saved.ok) throw new Error(saved.error);
    await refreshSignoffs(workflow);
  } catch (error) {
    state.errors.set(step.step, error.message);
  } finally {
    state.busy.delete(step.step);
    // eslint-disable-next-line no-use-before-define
    render();
  }
}

function openPreflight(step) {
  markAiOpened(step.step);
  sdk.actions.showPanel?.('preflight');
  // eslint-disable-next-line no-use-before-define
  render();
}

const requestPanel = () => currentWorkflow()?.requestStep?.target || state.requestPanel;

async function requestPublish() {
  const { result } = state;
  const panel = requestPanel();
  if (!result?.canRequest || !panel) return;
  const text = summarize(result);
  ui.summaryText.value = text;
  ui.summary.hidden = false;
  try {
    await navigator.clipboard.writeText(text);
    ui.summary.querySelector('label').textContent = 'Copied. Paste it into the request’s comment:';
  } catch {
    ui.summary.querySelector('label').textContent = 'Copy this into the request’s comment:';
    ui.summaryText.select();
  }
  sdk.actions.showPanel?.(panel);
}

// --- Rendering ---------------------------------------------------------------------------

function stepRow(step) {
  const status = step.waiting && step.status !== 'skipped' ? 'waiting' : step.status;
  const [icon, label] = ICONS[status];
  const li = el('li', `checks-step is-${status}`);
  if (step.status !== 'pass' && step.status !== 'skipped') li.classList.add(`fails-${step.ifFails}`);
  const mark = el('span', 'checks-icon', icon);
  mark.setAttribute('aria-hidden', 'true');
  const body = el('div', 'checks-body');
  const name = el('span', 'checks-name', step.step);
  const sr = el('span', 'checks-sr', `${label}: `);
  name.prepend(sr);
  body.append(name, el('span', 'checks-detail', step.detail));
  if (step.status !== 'pass' && step.status !== 'skipped' && step.help) {
    body.append(el('span', 'checks-help', step.help));
  }
  if (step.status !== 'skipped' && step.status !== 'pass' && step.ifFails === 'allow') {
    body.append(el('span', 'checks-note', 'Allowed to fail: publishing can still be requested.'));
  }

  const busy = state.busy.has(step.step);
  if (step.check === 'manual' && step.status !== 'skipped') {
    const signed = state.signoffs.get(state.selected)?.get(step.step);
    const actions = el('div', 'checks-actions');
    if (!signed || step.stale) {
      const btn = button(busy ? 'Signing off…' : `Sign off as ${step.role}`, () => signOff(step));
      btn.disabled = busy;
      actions.append(btn);
    }
    if (signed) {
      const btn = button(busy ? 'Saving…' : 'Undo sign-off', () => signOff(step, { undo: true }), 'checks-btn checks-btn-quiet');
      btn.disabled = busy;
      actions.append(btn);
    }
    body.append(actions);
  }
  if (step.check === 'ai' && step.status !== 'skipped' && step.status !== 'pass') {
    const actions = el('div', 'checks-actions');
    actions.append(button('Open Preflight', () => openPreflight(step)));
    body.append(actions);
  }
  if (state.errors.has(step.step)) body.append(el('span', 'checks-error', state.errors.get(step.step)));
  li.append(mark, body);
  return li;
}

function render() {
  const page = readPage(state.html, state.pagePath, { metadataHtml: state.savedHtml });
  const applicable = state.workflows.filter((w) => workflowApplies(w, page));

  if (!applicable.length) {
    ui.workflow.hidden = true;
    ui.status.textContent = state.workflows.length
      ? 'No workflow applies to this page.'
      : 'This site has no workflows yet. Add them to the /library/workflows sheet.';
    ui.status.className = 'checks-status';
    ui.problems.hidden = true;
    ui.steps.replaceChildren();
    ui.request.hidden = true;
    return;
  }

  if (!applicable.some((w) => w.name === state.selected)) state.selected = applicable[0].name;
  ui.workflow.hidden = applicable.length < 2;
  ui.workflow.replaceChildren(...applicable.map((w) => {
    const option = el('option', '', w.name);
    option.value = w.name;
    option.selected = w.name === state.selected;
    return option;
  }));

  const workflow = currentWorkflow();
  const result = runWorkflow(workflow, page, {
    signoffs: state.signoffs.get(workflow.name),
    aiOpened: aiOpened(),
    pageVersion: state.pageVersion,
  });
  state.result = result;

  ui.problems.hidden = !workflow.problems.length;
  ui.problems.replaceChildren(...workflow.problems.map((p) => el('li', '', p)));

  ui.steps.replaceChildren(...result.steps.map(stepRow));

  ui.status.className = `checks-status ${result.canRequest ? 'is-ready' : 'is-blocked'}`;
  ui.status.textContent = result.canRequest ? 'Ready to request publish.' : result.reason;

  ui.request.hidden = false;
  const installed = !!requestPanel();
  ui.requestBtn.disabled = !result.canRequest || !installed;
  ui.request.classList.toggle('is-ready', result.canRequest && installed);
  if (result.canRequest && !installed && state.configUnreadable) {
    ui.reason.textContent = 'The workflow passed, but you can’t read this site’s settings, so Request Publish can’t be found. Ask your site admin for read access to the site configuration.';
    ui.summary.hidden = true;
  } else if (result.canRequest && !installed) {
    ui.reason.textContent = 'The workflow passed, but Request Publish isn’t set up on this site yet, so there’s nowhere to send the request. Ask your site admin to set it up.';
    ui.summary.hidden = true;
  } else if (result.canRequest) {
    ui.reason.textContent = result.allowed.length
      ? `Passed, with ${result.allowed.length} allowed failure${result.allowed.length === 1 ? '' : 's'} that will be listed in the request.`
      : 'Every step passed.';
  } else {
    ui.reason.textContent = `Not available yet. ${result.reason}.`.replace('..', '.');
    ui.summary.hidden = true;
  }
}

function scheduleRun() {
  clearTimeout(runTimer);
  runTimer = setTimeout(render, RUN_DELAY);
}

// A sign-off is tied to the page version, which changes as the page is saved, so it is
// re-read shortly after edits stop.
// The saved page is re-read then too: the live copy has no metadata block, so metadata checks
// use the saved page's.
function scheduleVersion() {
  clearTimeout(versionTimer);
  versionTimer = setTimeout(async () => {
    const version = await getPageVersion(sdk.actions.daFetch, pageSource());
    if (version && version !== state.pageVersion) {
      state.pageVersion = version;
      // eslint-disable-next-line no-use-before-define
      await loadSaved();
      render();
    }
  }, VERSION_DELAY);
}

// --- Loading -----------------------------------------------------------------------------

async function loadSaved() {
  try {
    const resp = await sdk.actions.daFetch(`${DA_ADMIN}/source${pageSource()}`);
    if (resp.ok) state.savedHtml = await resp.text();
  } catch { /* keep the last saved copy */ }
}

async function loadWorkflows() {
  const resp = await sdk.actions.daFetch(`${DA_ADMIN}/source${state.root}${WORKFLOWS_PATH}`);
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`The workflows sheet couldn’t be read (${resp.status}).`);
  return parseWorkflows(await resp.json());
}

// The Request Publish panel's name, from the plugin's row in the site (or org) `library`
// sheet. The site config wins, as in Experience Workspace.
// Returns { panel, unreadable }: panel is '' when it isn't installed, and `unreadable` is true
// when the person can't read the site's settings, so "not installed" can't be told apart from
// "not allowed to look".
async function findRequestPanel() {
  const [org] = state.root.slice(1).split('/');
  const reads = await Promise.all([`${DA_ADMIN}/config${state.root}/`, `${DA_ADMIN}/config/${org}/`]
    .map(async (url) => {
      try {
        const resp = await sdk.actions.daFetch(url);
        return { status: resp.status, config: resp.ok ? await resp.json() : null };
      } catch {
        return { status: 0, config: null };
      }
    }));
  const row = reads.flatMap(({ config }) => config?.library?.data ?? [])
    .find((r) => r.title && String(r.path || '').toLowerCase().includes(REQUEST_PLUGIN_PATH));
  if (row) return { panel: row.title.trim().toLowerCase().replaceAll(' ', '-'), unreadable: false };
  const denied = (status) => status === 401 || status === 403;
  return { panel: '', unreadable: denied(reads[0].status) };
}

async function load() {
  ui.refresh.disabled = true;
  try {
    const [workflows, version, panel] = await Promise.all([
      loadWorkflows(),
      getPageVersion(sdk.actions.daFetch, pageSource()),
      findRequestPanel(),
      loadSaved(),
    ]);
    state.workflows = workflows;
    state.pageVersion = version;
    state.requestPanel = panel.panel;
    state.configUnreadable = panel.unreadable;
    await Promise.all(workflows.map((w) => refreshSignoffs(w).catch(() => {})));
    // No live document (older editor): check the saved page instead.
    if (state.html === null) state.html = state.savedHtml;
    render();
  } catch (error) {
    ui.status.textContent = error.message;
    ui.status.className = 'checks-status is-blocked';
  } finally {
    ui.refresh.disabled = false;
  }
}

(async function init() {
  sdk = await DA_SDK;
  const { context } = sdk;
  const site = context.site || context.repo;
  if (!context.org || !site || !context.path || context.path === '/') {
    ui.status.textContent = 'Open a page in Experience Workspace to check it.';
    return;
  }
  state.root = `/${context.org}/${site}`;
  state.pagePath = context.path.replace(/\.html$/, '');

  ui.workflow.addEventListener('change', () => {
    state.selected = ui.workflow.value;
    render();
  });
  ui.refresh.addEventListener('click', () => load());
  ui.requestBtn.addEventListener('click', () => requestPublish());

  try {
    sdk.actions.subscribeLiveDocument?.(({ html }) => {
      const first = state.html === null;
      state.html = html;
      if (first && state.workflows.length) render();
      else scheduleRun();
      scheduleVersion();
    });
  } catch { /* the editor doesn't share the live page: the saved page is checked instead */ }

  await load();
}());
