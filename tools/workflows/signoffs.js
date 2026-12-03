/*
 * Sign-off sheets for a workflow's manual steps (proof of concept). See
 * docs/ew-workflows-design.md, "Sign-offs".
 *
 * One sheet per role and page: /library/signoffs/{role}{page path}, e.g.
 * /library/signoffs/legal/products/widget. Rows are only ever added: a sign-off, or an undo
 * (undone: "true"). The latest row for a step wins. Document Authoring permissions on
 * /library/signoffs/{role}/** decide who can sign for that role.
 */

const DA_ADMIN = 'https://admin.da.live';
const IMS_PROFILE = 'https://ims-na1.adobelogin.com/ims/profile/v1';

export const signoffPath = (root, role, pagePath) => `${root}/library/signoffs/${role}${pagePath}.json`;

async function readRows(daFetch, path) {
  const resp = await daFetch(`${DA_ADMIN}/source${path}`);
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`Sign-offs couldn't be read (${resp.status})`);
  const json = await resp.json();
  return Array.isArray(json?.data) ? json.data : [];
}

/** The page's last-modified value: a sign-off is tied to the version it was given for. */
export async function getPageVersion(daFetch, pageSourcePath) {
  const resp = await daFetch(`${DA_ADMIN}/source${pageSourcePath}`, { method: 'HEAD' });
  return resp.ok ? resp.headers.get('last-modified') || '' : '';
}

/**
 * The current sign-off for each manual step of a workflow, for a page.
 * @returns {Promise<Map<string, { by, at, version, role }>>}
 */
export async function loadSignoffs(daFetch, {
  root, pagePath, workflow, roles,
}) {
  const signoffs = new Map();
  await Promise.all([...new Set(roles)].map(async (role) => {
    const rows = await readRows(daFetch, signoffPath(root, role, pagePath)).catch(() => []);
    rows.filter((row) => row.workflow === workflow).forEach((row) => {
      if (String(row.undone).toLowerCase() === 'true') signoffs.delete(row.step);
      else {
        signoffs.set(row.step, {
          by: row.by, at: row.at, version: row['page version'], role,
        });
      }
    });
  }));
  return signoffs;
}

/** The signed-in person's email, from their Adobe profile, as Request Publish does. */
export async function getSignerEmail(token, fetchImpl = fetch) {
  if (!token) return '';
  try {
    const resp = await fetchImpl(IMS_PROFILE, { headers: { Authorization: `Bearer ${token}` } });
    if (!resp.ok) return '';
    const profile = await resp.json();
    return profile.email || '';
  } catch {
    return '';
  }
}

/**
 * Adds a sign-off (or an undo) for a step. Re-reads the sheet first, so a sign-off saved
 * by someone else a moment ago isn't lost.
 */
export async function recordSignoff(daFetch, {
  root, pagePath, role, workflow, step, by, version, undone = false,
}) {
  const path = signoffPath(root, role, pagePath);
  const rows = await readRows(daFetch, path);
  rows.push({
    step, workflow, by, at: new Date().toISOString(), 'page version': version, undone: undone ? 'true' : '',
  });
  const sheet = {
    total: rows.length, limit: rows.length, offset: 0, data: rows, ':type': 'sheet',
  };
  const body = new FormData();
  body.append('data', new Blob([JSON.stringify(sheet)], { type: 'application/json' }));
  const resp = await daFetch(`${DA_ADMIN}/source${path}`, { method: 'POST', body });
  if (resp.ok) return { ok: true };
  const denied = resp.status === 401 || resp.status === 403;
  return {
    ok: false,
    error: denied ? `Only ${role} can sign off this step.` : 'The sign-off couldn’t be saved. Try again.',
  };
}
