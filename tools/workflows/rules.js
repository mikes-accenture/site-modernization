/*
 * Workflow rule engine (proof of concept). See docs/ew-workflows-design.md.
 *
 * Reads workflows from the /library/workflows sheet, checks a page's HTML against one, and
 * decides whether its final Request publish step is available. No editor or network code
 * lives here, so the same rules run in the Checks panel, folder checks and, later, a service.
 * Page HTML is the Edge Delivery format (sections are `main > div`, blocks are
 * `div.<block-name>`, page metadata is `div.metadata`): both the editor's live document and
 * saved Document Authoring pages use it.
 */

export const IF_FAILS = ['stop', 'block', 'allow'];
const DEFAULT_IF_FAILS = 'block';

// Check types the engine knows. Adding one here is the only code change a new type needs.
export const CHECK_TYPES = [
  'count', 'metadata', 'alt-text', 'no-text', 'no-links', 'heading-order', 'block',
  'manual', 'ai', 'request-publish',
];

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i;

// --- Sheet -----------------------------------------------------------------------------

// "If it fails", "if_it_fails" and "If-It-Fails" all become "if it fails".
const columnName = (key) => key.toLowerCase().replace(/[\s_-]+/g, ' ').trim();

// Metadata keys as Edge Delivery reads them: "Publication Date" is publication-date.
const metadataKey = (key) => key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function normalizeRow(row) {
  const out = {};
  Object.entries(row).forEach(([key, value]) => {
    out[columnName(key)] = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  });
  return out;
}

function sheetTabs(json) {
  if (json?.[':type'] === 'multi-sheet' || Array.isArray(json?.[':names'])) {
    return (json[':names'] ?? []).map((name) => ({ name, rows: json[name]?.data ?? [] }));
  }
  if (Array.isArray(json?.data)) return [{ name: json[':sheetname'] || 'Workflow', rows: json.data }];
  return [];
}

function isValidSelector(selector) {
  try {
    document.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

function stepProblem(step) {
  const { check, target, value } = step;
  if (!check) return 'has no check type';
  if (!CHECK_TYPES.includes(check)) return `uses an unknown check type “${check}”`;
  if (step.ifFails && !IF_FAILS.includes(step.ifFails)) {
    return `has “${step.ifFails}” under “if it fails” (use stop, block or allow)`;
  }
  if (check === 'count' && !target) return 'needs a target (what to count)';
  if (check === 'count' && !isValidSelector(target)) return `has a target “${target}” that isn't a valid selector`;
  if (check === 'metadata' && !target) return 'needs a target (the metadata key)';
  if (['no-text', 'no-links', 'block'].includes(check) && !target) return 'needs a target';
  if (check === 'block' && !/^[a-z0-9-]+$/i.test(target)) return `has a block name “${target}” that isn't valid`;
  if (check === 'manual' && !step.role) return 'needs a role (who signs off)';
  if (check === 'count' && value && !/^(?:[<>]=?\s*)?\d+(?:\s*-\s*\d+)?$/.test(value)) return `has a value “${value}” that isn't a number or range`;
  return null;
}

/**
 * Parses the workflows sheet (one tab per workflow, one row per step).
 * @returns {Array<{ name, steps, requestStep, problems }>}
 */
export function parseWorkflows(json) {
  return sheetTabs(json).map(({ name, rows }) => {
    const problems = [];
    const all = rows.map(normalizeRow)
      .filter((row) => row.step || row.check)
      .map((row, i) => ({
        index: i,
        step: row.step || `Step ${i + 1}`,
        check: (row.check || '').toLowerCase(),
        target: row.target || '',
        value: row.value || '',
        ifFails: (row['if it fails'] || '').toLowerCase(),
        appliesTo: row['applies to'] || '',
        role: (row.role || '').toLowerCase(),
        help: row.help || '',
      }));
    all.forEach((step) => {
      const problem = stepProblem(step);
      if (problem) problems.push(`“${step.step}” ${problem}.`);
    });
    const requestIndexes = all.filter((s) => s.check === 'request-publish').map((s) => s.index);
    if (!requestIndexes.length) problems.push('The last step must be a request-publish step.');
    else if (requestIndexes.length > 1 || requestIndexes[0] !== all.length - 1) {
      problems.push('The request-publish step must be the last step, and appear once.');
    }
    const requestStep = all.at(-1)?.check === 'request-publish' ? all.at(-1) : null;
    const steps = all.filter((s) => s.check !== 'request-publish')
      .map((s) => ({ ...s, ifFails: s.ifFails || DEFAULT_IF_FAILS }));
    return {
      name, steps, requestStep, problems,
    };
  });
}

// --- Page ------------------------------------------------------------------------------

const mainOf = (html) => {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  return doc.querySelector('main') ?? doc.body;
};

function readMetadata(main) {
  const metadata = new Map();
  main.querySelectorAll('.metadata').forEach((block) => {
    [...block.children].forEach((row) => {
      const [key, value] = row.children;
      const name = metadataKey(key?.textContent ?? '');
      if (name) metadata.set(name, value?.textContent.trim() ?? '');
    });
  });
  return metadata;
}

/**
 * Reads what the checks need from a page's HTML.
 *
 * The editor's live copy of a page has no metadata block: Experience Workspace removes it when
 * it renders the page for preview, as Edge Delivery does when it publishes. So pass the saved
 * page as `metadataHtml`, and the metadata is read from there when the live copy has none.
 * @param {string} html The page to check (the live copy, or a saved page)
 * @param {string} path The page's path in the site, e.g. /blog/post
 * @param {{ metadataHtml?: string }} [opts]
 */
export function readPage(html, path = '/', { metadataHtml } = {}) {
  const main = mainOf(html);
  let metadata = readMetadata(main);
  let metadataSource = 'page';
  if (!metadata.size && metadataHtml) {
    metadata = readMetadata(mainOf(metadataHtml));
    metadataSource = 'saved';
  }
  // Checks look at content, not the metadata block or editor markers.
  const content = main.cloneNode(true);
  content.querySelectorAll('.metadata, .section-metadata, .block-marker').forEach((el) => el.remove());
  return {
    path,
    main: content,
    metadata,
    metadataSource,
    template: (metadata.get('template') || '').toLowerCase(),
  };
}

// --- Applies to --------------------------------------------------------------------------

function globToRegExp(glob) {
  const pattern = glob.replace(/\/+$/, '')
    .split('/')
    .map((part) => {
      if (part === '**') return '\u0000';
      return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*');
    })
    .join('/')
    // "/blog/**" matches /blog and everything below it.
    .replaceAll('/\u0000', '(?:/.*)?')
    .replaceAll('\u0000', '.*');
  return new RegExp(`^${pattern}$`);
}

/** True when a step's "applies to" matches the page (empty means every page). */
export function stepApplies(step, page) {
  const patterns = step.appliesTo.split(',').map((p) => p.trim()).filter(Boolean);
  if (!patterns.length) return true;
  return patterns.some((pattern) => {
    if (pattern.toLowerCase().startsWith('template:')) {
      return page.template === pattern.slice('template:'.length).trim().toLowerCase();
    }
    return globToRegExp(pattern.startsWith('/') ? pattern : `/${pattern}`).test(page.path);
  });
}

/** A workflow is offered for a page when at least one of its steps applies to it. */
export const workflowApplies = (workflow, page) => workflow.steps.some((s) => stepApplies(s, page));

// --- Checks ------------------------------------------------------------------------------

function fitsCount(count, value) {
  const spec = value.replaceAll(' ', '') || '>=1';
  const range = spec.match(/^(\d+)-(\d+)$/);
  if (range) return count >= Number(range[1]) && count <= Number(range[2]);
  const cmp = spec.match(/^([<>]=?)(\d+)$/);
  if (cmp) {
    const n = Number(cmp[2]);
    return {
      '>': count > n, '>=': count >= n, '<': count < n, '<=': count <= n,
    }[cmp[1]];
  }
  return count === Number(spec);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = (items) => items.map((i) => `“${i}”`).join(', ');
const words = (target) => target.split(',').map((w) => w.trim()).filter(Boolean);

const CHECKS = {
  count({ target, value }, page) {
    const count = page.main.querySelectorAll(target).length;
    return { pass: fitsCount(count, value), detail: `Found ${count}` };
  },

  metadata({ target, value }, page) {
    const text = page.metadata.get(metadataKey(target)) ?? '';
    // Metadata from the saved page lags the live copy by a few seconds after an edit.
    const saved = page.metadataSource === 'saved' ? ' (as last saved)' : '';
    if (!text) return { pass: false, detail: `No ${target} in the metadata${saved}` };
    const spec = value.toLowerCase();
    const { length } = [...text];
    const range = spec.match(/^(\d+)\s*-\s*(\d+)$/);
    const limit = spec.match(/^(min|max)\s*(\d+)$/);
    if (range) {
      const [min, max] = [Number(range[1]), Number(range[2])];
      return { pass: length >= min && length <= max, detail: `${length} characters (${min} to ${max})` };
    }
    if (limit) {
      const n = Number(limit[2]);
      const pass = limit[1] === 'max' ? length <= n : length >= n;
      return { pass, detail: `${length} characters (${limit[1] === 'max' ? 'at most' : 'at least'} ${n})` };
    }
    if (spec.includes('|')) {
      const options = spec.split('|').map((o) => o.trim());
      return { pass: options.includes(text.toLowerCase()), detail: `“${text}”` };
    }
    return { pass: true, detail: `“${text.length > 60 ? `${text.slice(0, 57)}…` : text}”` };
  },

  'alt-text': (step, page) => {
    const images = [...page.main.querySelectorAll('img')];
    const missing = images.filter((img) => {
      const alt = (img.getAttribute('alt') || '').trim();
      const file = (img.getAttribute('src') || '').split('?')[0].split('/').pop();
      return !alt || IMAGE_FILE.test(alt) || alt === file;
    });
    if (!images.length) return { pass: true, detail: 'No images' };
    return {
      pass: !missing.length,
      detail: missing.length ? `${missing.length} of ${plural(images.length, 'image')} without alt text` : `${plural(images.length, 'image')}, all described`,
    };
  },

  'no-text': ({ target }, page) => {
    const text = page.main.textContent.toLowerCase();
    const found = words(target).filter((w) => text.includes(w.toLowerCase()));
    return { pass: !found.length, detail: found.length ? `Found ${list(found)}` : 'None found' };
  },

  'no-links': ({ target }, page) => {
    const fragments = words(target).map((w) => w.toLowerCase());
    const bad = [...page.main.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href'))
      .filter((href) => fragments.some((f) => href.toLowerCase().includes(f)));
    return {
      pass: !bad.length,
      detail: bad.length ? `${plural(bad.length, 'link')}: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}` : 'None found',
    };
  },

  'heading-order': (step, page) => {
    const headings = [...page.main.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    if (!headings.length) return { pass: false, detail: 'No headings' };
    const first = Number(headings[0].tagName[1]);
    if (first !== 1) return { pass: false, detail: `Starts with H${first}, not H1` };
    for (let i = 1; i < headings.length; i += 1) {
      const [prev, cur] = [Number(headings[i - 1].tagName[1]), Number(headings[i].tagName[1])];
      if (cur > prev + 1) {
        const text = headings[i].textContent.trim().slice(0, 40);
        return { pass: false, detail: `H${prev} is followed by H${cur} (“${text}”)` };
      }
    }
    return { pass: true, detail: plural(headings.length, 'heading') };
  },

  block({ target, value }, page) {
    const count = page.main.querySelectorAll(`:scope > div > div.${CSS.escape(target.toLowerCase())}`).length;
    const spec = value.toLowerCase() || 'required';
    const limit = spec.match(/^(min|max)\s*(\d+)$/);
    let pass;
    if (spec === 'forbidden') pass = count === 0;
    else if (limit) pass = limit[1] === 'max' ? count <= Number(limit[2]) : count >= Number(limit[2]);
    else pass = count > 0;
    return { pass, detail: count ? `${plural(count, target)} on the page` : `No ${target} on the page` };
  },

  manual(step, page, ctx) {
    const signoff = ctx.signoffs?.get(step.step);
    if (!signoff) return { pass: false, waiting: true, detail: `Waiting for ${step.role} to sign off` };
    const on = new Date(signoff.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    if (ctx.pageVersion && signoff.version && signoff.version !== ctx.pageVersion) {
      return {
        pass: false, waiting: true, stale: true, detail: `Changed since ${signoff.by} signed off on ${on}`,
      };
    }
    return { pass: true, detail: `Signed off by ${signoff.by} on ${on}` };
  },

  ai(step, page, ctx) {
    return ctx.aiOpened?.has(step.step)
      ? { pass: true, detail: 'Opened for this version of the page' }
      : { pass: false, waiting: true, detail: 'Not run yet' };
  },
};

/**
 * Runs a workflow on a page.
 * Statuses: pass, failed (block), allowed (allow), stopped (stop), skipped (after a stop).
 * `waiting` marks manual and AI steps that haven't been done yet.
 * @param {object} ctx { signoffs: Map(step -> { by, at, version }), aiOpened: Set(step),
 *   pageVersion }
 */
export function runWorkflow(workflow, page, ctx = {}) {
  let stoppedAt = null;
  const steps = workflow.steps.filter((step) => stepApplies(step, page)).map((step) => {
    if (stoppedAt) return { ...step, status: 'skipped', detail: 'Runs after the step above passes' };
    let result;
    try {
      result = CHECKS[step.check](step, page, ctx);
    } catch (error) {
      result = { pass: false, detail: `This step couldn't run: ${error.message}` };
    }
    if (result.pass) return { ...step, ...result, status: 'pass' };
    const status = { stop: 'stopped', block: 'failed', allow: 'allowed' }[step.ifFails];
    if (status === 'stopped') stoppedAt = step;
    return { ...step, ...result, status };
  });

  const failed = steps.filter((s) => s.status === 'failed');
  const allowed = steps.filter((s) => s.status === 'allowed');
  let reason = '';
  if (workflow.problems.length) reason = 'This workflow can’t run until its sheet is fixed.';
  else if (stoppedAt) reason = `Stopped at: ${stoppedAt.step}`;
  else if (failed.length) reason = `Fix ${plural(failed.length, 'step')} first`;
  return {
    workflow: workflow.name,
    steps,
    stoppedAt,
    failed,
    allowed,
    canRequest: !reason,
    reason,
  };
}

/** A short, plain summary for the publish request's comment. */
export function summarize(result) {
  const passed = result.steps.filter((s) => s.status === 'pass').length;
  const lines = [`Checks: “${result.workflow}” workflow passed (${passed} of ${plural(result.steps.length, 'step')}).`];
  if (result.allowed.length) {
    lines.push(`Allowed to fail: ${result.allowed.map((s) => `${s.step} (${s.detail})`).join('; ')}.`);
  }
  return lines.join(' ');
}
