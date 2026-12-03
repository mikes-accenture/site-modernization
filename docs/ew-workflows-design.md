# Workflows in Experience Workspace: design

Status: proposal, with a proof of concept (Checks panel). Author: Mike. Date: 2026-12-03.

## Goal

Let a site define its own publishing workflows (an ordered list of checks and sign-offs ending
in a publish request) in a sheet, and let authors run them from Experience Workspace (EW).
Basic checks should be instant and rule-based. AI checks, like Preflight, become one optional
step instead of the only way to check a page.

Authors don't get publish rights. The last step of every workflow is **Request publish**, using
Adobe's Request Publish feature, and an approver publishes. Each step says whether it may fail
and the request still go ahead, or whether the workflow stops there.

## What EW allows today (from the da-live source and aem.live docs, 2026-12-03)

| Fact | Consequence |
|---|---|
| Preflight posts the previewed page URL to Adobe's Experience Governance service (`experience-context.adobe.io`). Its only setting is on/off (built-in Prepare action). | Its checks can't be configured or replaced with rules. |
| The editor's Publish waits only for the built-in Preflight (`nx-preflight-run` / `nx-preflight-status`). | A custom panel can't hold up the Publish button, but roles can (see Publish step). |
| Every preview and publish is checked against the person's Edge Delivery role, whichever tool they use (editor, Sidekick, Prepare menu, bulk). `basic_author` can preview but not publish; `basic_publish` can also publish and unpublish. | Without publish rights, an author's page only goes live when someone with them publishes it. |
| Adobe's **Request Publish**: authors submit a request from the editor; approvers chosen by path rules get an email and approve, which publishes. Authors need `basic_author`, approvers `basic_publish`. | The approval half of the workflow exists; the workflow only needs to lead into it. |
| The Request Publish plugin always previews the page before sending the request, finds the author's email from their Adobe sign-in profile, and takes a typed comment. It has no way to prefill the comment. Requests go to an Adobe-run service whose API isn't documented. | The documented hand-off is opening the plugin; filling in its comment for the author isn't. |
| The App SDK gives a panel the open page's HTML and sends it again after every edit (`subscribeLiveDocument`, host capability `liveDocument: 1`). | Checks can run live on unsaved, unpreviewed content, with no service call. |
| The SDK can open another panel (`showPanel`), e.g. `preflight`, or a library panel by its name. | Steps can hand off to Preflight and to Request Publish. |
| The Prepare menu (next to Preview and Publish) takes custom items from the `prepare` config sheet. | A "Run checks" item can live where authors already look before publishing. |
| Library panels are rows in the config `library` sheet (as for Pages and Templates). | The Checks panel is registered the same way. |

## The workflow sheet

One multi-sheet document per site at **`/library/workflows`**. **Each tab is one workflow**
("Before publishing", "Blog post", "Product page"). Each row is one step, run in order from the
top. **The last row of every workflow is the `request-publish` step.**

| Column | Required | Meaning |
|---|---|---|
| `step` | yes | What authors see, e.g. "Has a description". |
| `check` | yes | The check type (see below). |
| `target` | depends | What the check looks at: a metadata key, element, block name, words. |
| `value` | depends | The rule: a number, range, `required`, `forbidden`. |
| `if it fails` | no | `stop`, `block` (default) or `allow`. See below. |
| `applies to` | no | Which pages: path patterns such as `/blog/**`, comma separated, or `template:basic-page`. Default: all pages. |
| `role` | manual only | Who may sign off, e.g. `legal`. See Sign-offs. |
| `help` | no | How to fix it, shown when the step fails. |

### When a step fails: `if it fails`

| Value | Later steps | Request publish | Use for |
|---|---|---|---|
| `stop` | Not run. The workflow stops at this step and shows it as the place to start. | Not available until this step passes. | Gates where order matters: a sign-off that must come before the rest, or a check that makes later ones pointless (no main heading, so heading order can't be judged). |
| `block` (default) | Still run, so the author sees every problem at once. | Not available until this step passes. | Most required checks. |
| `allow` | Still run. | Still available. The failure is shown as a warning and listed in the request's comment text. | Advice: title length, a missing hero on a blog post. |

A step that applies to the page and hasn't passed counts as failed: a `manual` step not yet
signed off, or an `ai` step not yet run. So a `manual` step marked `stop` makes the workflow
wait for that sign-off before running anything after it.

Why three values rather than two: with only "stop" and "allow", every required check has to
stop the workflow, so authors would fix one problem, re-check, find the next, and so on.
`block` keeps the guarantee (no request until it passes) while showing everything at once.
`stop` stays for the cases where order genuinely matters.

Example "Before publishing" tab:

| step | check | target | value | if it fails | applies to | role | help |
|---|---|---|---|---|---|---|---|
| One main heading | count | h1 | 1 | stop | | | Use one Heading 1 for the page title. |
| Headings in order | heading-order | | | allow | | | Don't skip levels (H2 then H4). |
| Has a description | metadata | description | 50-160 | block | | | Add a Description to the metadata block. |
| Title isn't too long | metadata | title | max 60 | allow | | | Search results cut titles after about 60 characters. |
| Images have alt text | alt-text | | | block | | | Describe each image for screen readers. |
| No placeholder text | no-text | lorem ipsum, TODO, TBD | | block | | | |
| No preview links | no-links | aem.page, hlx.page, localhost | | allow | | | Link to the live site instead. |
| Has a hero | block | hero | required | allow | /blog/** | | |
| Legal has reviewed | manual | | | stop | /products/** | legal | Ask Legal to review and sign off. |
| Brand check (AI) | ai | preflight | | allow | | | Runs Adobe's AI checks. |
| Request publish | request-publish | | | | | | Sends the page to the approvers for this folder. |

### Check types

A small, fixed set the code knows how to run. Authors combine them in the sheet; adding a new
type is a code change.

| check | target | value | Passes when |
|---|---|---|---|
| `count` | element or block selector (`h1`, `.cards`) | `1`, `0`, `>=1`, `1-3` | The number of matches fits. |
| `metadata` | metadata key | `required`, `min-max` (characters), `max N`, `a\|b\|c` | The page metadata has the key and the value fits. |
| `alt-text` | (images in page) | | Every image has alt text that isn't empty or a file name. |
| `no-text` | comma-separated words or phrases | | None appear in the page text (case-insensitive). |
| `no-links` | comma-separated host or path fragments | | No link contains them. |
| `heading-order` | | | Headings start at H1 and never skip a level. |
| `block` | block name | `required`, `forbidden`, `max N` | The block's presence fits. |
| `manual` | | | Someone with the step's `role` has signed it off (see Sign-offs). |
| `ai` | `preflight` | | Never runs automatically: shows a Run button that opens Preflight. Counts as done once the author has opened it for this version of the page. The panel can't read Preflight's findings, so they're the author's (and approver's) to judge; mark `ai` steps `allow` unless that's acceptable. |
| `request-publish` | | | The final step, see below. Must be the last row; `if it fails` doesn't apply. |

Checks run on a parsed copy of the page (`DOMParser`), so selectors from the sheet can't run
scripts. A sheet problem (unknown check type, invalid selector, `request-publish` missing or
not last) is shown as "This workflow can't run: …" and Request publish is unavailable, so a
broken sheet can't let pages through.

### The final step: `request-publish`

- **Available** when the workflow reached it (no `stop` step failed) and no `block` step failed.
  The step then shows a **Request publish** button and a list of any `allow` failures.
- **Unavailable** otherwise, with the reason: "Stopped at: Legal has reviewed" or "Fix 2 steps
  first", each linking to its step.
- **Pressing it** opens Adobe's Request Publish plugin for the same page (`showPanel`). The
  plugin previews the page, asks for the author's comment, and notifies the approvers set for
  the page's folder. Because the comment can't be prefilled, the step first copies a short
  summary ("Checks: Before publishing passed; warnings: Title isn't too long") to the
  clipboard and asks the author to paste it in.
- Pages that match no workflow show "No workflow applies to this page" and no button. Whether
  such pages can still be requested through the plugin directly is a site choice (see
  Publish step).

## Where it runs

Both use one shared rule engine (`tools/workflows/rules.js`): it takes page HTML plus a
workflow and returns a result per step, so a rule behaves the same everywhere.

### 1. Checks panel: the page being edited (build first)

- A library panel `Checks` (`/tools/checks/checks.html`), registered in the config `library`
  sheet. It can also be opened from a Prepare menu item ("Run checks").
- It reads `/library/workflows`, keeps the workflows whose `applies to` matches the open page,
  and subscribes to the live document, so results update as the author types.
- Steps are listed in order: ✓ passed, ! failed but allowed, ✗ failed, ⏸ stopped here,
  — not run (after a stop), ○ waiting (sign-off or AI), each with its `help` text. The last row
  is the Request publish step.
- **Approvers use it too.** Opening a requested page shows the same results, so an approver can
  see whether the workflow passed before approving.
- Read-only at first. Later, simple failures could offer a fix through the SDK's
  replace-selected-block action.

### 2. Pages panel: many pages at once

- A "Check folder" action runs a chosen workflow over every page in a folder. It reads each
  saved page from Document Authoring, not the live editor, and lists pages that can't be
  requested yet and why; a click opens the page.
- Reads sign-offs as well, so it doubles as a status report ("12 of 15 product pages ready to
  request").

## How the Checks panel runs (proof of concept)

No AI is involved. The Checks panel is plain JavaScript from the site's repo, running in the
author's browser. Every check is a fixed rule, so the same page always gets the same result.
Nothing runs on a server of ours.

### What loads

1. **The editor loads the panel's page.** The `Checks` row in the site config's `library` sheet
   points to `/tools/checks/checks.html`, served from the site
   (`main--{site}--{org}.aem.live`) and shown in a frame in the side panel.
2. **That page runs three scripts from the repo:**
   - `tools/checks/checks.js`: the panel (screen, buttons, loading).
   - `tools/workflows/rules.js`: the rule engine.
   - `tools/workflows/signoffs.js`: reading and saving sign-offs.

   It also loads Adobe's App SDK (`da.live/nx/utils/sdk.js`), which links the panel to the
   editor and passes it the signed-in author's credentials.
3. **On start-up** (`init` and `load` in `checks.js`), the panel reads from Document Authoring:
   - the `/library/workflows` sheet;
   - the site and org config, to find whether Request Publish is installed;
   - the page's last-saved time, which ties sign-offs to a version;
   - the page as last saved, for its metadata (see below);
   - the sign-off sheets for any manual steps.
4. **It subscribes to the open page** (`subscribeLiveDocument`). The editor sends the page's
   HTML, then sends it again after each edit.

**The live copy has no metadata block.** The editor builds it with the same conversion as its
layout preview, which removes the metadata block (`removeMetadata` in da-live's `prose2aem`),
as Edge Delivery does when it publishes a page. So `metadata` checks, and `applies to` rules
using `template:`, read the metadata from the saved page instead. A few seconds after edits
stop, when the page's last-saved time changes, the panel re-reads the saved page. A metadata
change therefore shows up once the editor has saved it, not instantly, and a failing step says
"(as last saved)".

### What runs on every edit

About 300 ms after the author stops typing, `render` in `checks.js` calls the rule engine:

- `parseWorkflows` turns the sheet rows into steps and flags sheet problems.
- `readPage` parses the HTML with the browser's own parser (`DOMParser`), and reads the metadata
  from the saved page when the live copy has none.
- `runWorkflow` runs each step in order, applies `stop`, `block` or `allow`, and decides whether
  Request publish is available.

The checks themselves are simple operations:

| Check | What the code does |
|---|---|
| `count`, `block` | Counts elements matching a selector, e.g. `h1`. |
| `metadata` | Reads a value from the metadata table and checks its length or allowed values. |
| `alt-text` | Looks at each image's alt attribute. |
| `no-text`, `no-links` | Searches the page text or link addresses for given words. |
| `heading-order` | Walks the headings and compares their levels. |
| `manual` | Looks up the step in the sign-off sheet and compares the page version. |
| `ai` | Only checks whether the author opened Preflight for this version. |

### Network calls

| When | Call | To |
|---|---|---|
| Loading, Refresh | Read workflows sheet, configs, sign-off sheets | Document Authoring (`admin.da.live`) |
| A few seconds after edits | Read the page's last-saved time | Document Authoring |
| Sign off | Read the signer's email from their Adobe profile, then add a row to the sign-off sheet | Adobe sign-in (`ims-na1.adobelogin.com`), Document Authoring |
| Open Preflight, Request publish | Ask the editor to open that panel (`showPanel`) | The editor, not a network call |

All calls run as the signed-in author, through the App SDK's credentials.

### Where AI comes in

Only in an `ai` step, and only when the author clicks **Open Preflight**. That opens Adobe's
Preflight panel, which sends the previewed page to Adobe's governance service. The Checks panel
never sees Preflight's findings; it only records that the author opened it. Request publish
opens Adobe's Request Publish plugin, which talks to Adobe's Request Publish service; that
isn't AI either.

### What this means

- **No cost and no wait.** Checks run instantly in the browser, on unsaved edits too.
- **Results are predictable.** A rule only finds what it's told to look for: `no-text` catches
  "TODO" but not "to be confirmed". Anything needing judgement (tone, brand voice, claims) is
  left to an opt-in AI step or a manual sign-off.
- **Changing the rules needs no code.** Edit `/library/workflows` in Document Authoring, then use
  Refresh in the panel. A new kind of check (a new `check` type) is a code change in `rules.js`.

## Publish step

The editor's Publish button can't be held up by a custom workflow, but publishing itself can:
take publish rights away from authors, and make the workflow's last step the way a page goes
live. Two ways to fill that last step were considered.

| | A. Request publish (chosen) | B. Automatic publish (possible later) |
|---|---|---|
| Final step | Opens Adobe's Request Publish; an approver reviews and publishes. | A service publishes as soon as the workflow passes. |
| Who has publish rights | Approvers (`basic_publish`). | A service, through an Admin API key with the `publish` role. |
| What we build | The Checks panel only. Request Publish is Adobe's. | The Checks panel plus a small service (Cloudflare Worker or App Builder). |
| Trust | An approver looks at every page. | The service must re-run the workflow itself on the previewed page, never trusting the panel's "passed", read sign-offs itself, and confirm the preview didn't change before publishing. |
| Works today | Yes. | Yes, with the service to build, host and secure (key storage and rotation). |

**Decision: A.** It works with Adobe's supported feature, keeps a person in the loop, and needs
no service of our own. B stays an option for low-risk areas later; the two can be combined
(publish automatically when a workflow has no `manual` steps, otherwise request approval),
because both rely on the same shared rule engine.

The rest of this section describes A.

### Roles

| Who | Edge Delivery role | Can |
|---|---|---|
| Authors | `basic_author` | Edit, preview, run workflows, request publish. |
| Approvers | `basic_publish` (or `publish`) | Everything authors can, plus publish and unpublish. |
| A few admins | `admin` | Emergencies, outside the workflow. |

Roles must be set explicitly. A site whose access settings use `requireAuth: auto` with no
default role gives signed-in users `basic_publish` (per the aem.live admin roles docs), which
can publish. Setting the site's default role to `basic_author`, and listing approvers under
`basic_publish`, is what removes publishing from authors. (The site-modernization site is
currently `requireAuth: auto` with no default role.)

### Request Publish setup

Per Adobe's Request Publish docs:

1. Register the site in the Publish Requests Setup app (email provider, sender, allowed email
   domains; production sites need their own email provider).
2. Choose "Request Publish - Single Step". The app adds the plugin to the `library` sheet and
   the Publish Requests inbox to the `apps` sheet.
3. Add approval rules by path (`publish-workflow-config` tab): pattern, approvers, cc.
4. Give all authors and approvers write access to
   `/{org}/{site}/.da/publish-workflow-requests.json` in DA permissions.

Only Adobe's Request Publish service writes its configuration (the `library` and `apps` rows
and the `publish-workflow-*` tabs), through the setup app and the signed-in user. Its code says
so: one writer keeps the eventually consistent DA config safe. So these rows aren't edited by
hand or by our tools. Email is the usual blocker: Adobe's demo email provider is only for
verified @adobe.com accounts, so other teams need their own email API (custom-api, in the same
JSON shape as SendGrid's mail-send API) before registering.

The Checks panel finds the installed plugin by its path (`/tools/plugins/request-for-publish/`)
in the site or org `library` sheet and opens it by that row's panel name. Until Request Publish
is installed, a passing workflow says so instead of offering a button that opens nothing.

### Closing the side door

With the plugin in the `library` sheet, an author could open it directly and request publish
without running the workflow. Ways to handle it, from simplest:

- **Approvers check.** Approvers open the page and see the Checks panel's results before
  approving. Combined with the pasted summary, this is enough for most sites.
- **Approval rules per workflow area.** Approvers for `/products/**` know those pages need the
  Legal sign-off and can see it in the Checks panel.
- **Hide the plugin from authors** (later, needs the undocumented API). If the Checks panel
  submitted requests itself through the Request Publish service, the plugin's library row could
  be removed, leaving the workflow as the only way to request. That depends on an API Adobe
  doesn't document today, so it's not part of this design.

The roles are the real gate: nothing reaches the live site without an approver.

## Sign-offs

Decision: manual steps are recorded in shared **sign-off sheets**, not in authors' browsers and
not in page content. Every author sees the same status, there's an audit trail, and pages are
never edited by a tick.

**Layout:** one sheet per role and page, at **`/library/signoffs/{role}/{page path}`**, e.g.
`/library/signoffs/legal/products/widget`. Each row records one sign-off:

| step | workflow | by | at | page version |
|---|---|---|---|---|
| Legal has reviewed | Before publishing | jane.doe@example.com | 2026-12-03T18:40:00Z | Wed, 03 Dec 2026 18:31:07 GMT |

Why this layout:

- **Fewer write conflicts.** Saving a sheet replaces the whole file, so a single shared sheet
  would lose sign-offs when two people tick at once. One small sheet per role and page makes
  that rare. Before saving, the panel re-reads the sheet and adds its row.
- **Real roles.** Document Authoring permissions (the `permissions` sheet in the org config)
  can limit write access to `/library/signoffs/legal/**` to the legal team's group, so only
  they can sign legal steps. Without that, anyone who can edit could tick any box.
- **Stale sign-offs show up.** Each sign-off stores the page's last-modified value at the time.
  If the page has changed since, the step shows "Changed since signed off by Jane on 3 Dec"
  and counts as not signed, so it fails according to its `if it fails` value.
- **Who signed** comes from the signer's Adobe sign-in profile (`ims/profile/v1` with the
  panel's token), as the Request Publish plugin does.

Rules:

- Sign-off sheets must never be previewed or published, so they stay off the public site.
  `/library/signoffs/` should be excluded from any bulk publish.
- Un-signing adds a row with an `undone` marker, rather than deleting, so history is kept.

## To verify while prototyping

- ~~That the live document HTML includes the metadata block.~~ Answered 2026-12-03: it doesn't
  (found in the real editor on `/blog/checks-test`); metadata is read from the saved page.
- That `showPanel` opens the installed Request Publish plugin, found by its path, on the page
  being edited.
- That DA path permissions behave as described for a group-restricted sign-off folder.
- How the site's default role is changed to `basic_author` without locking anyone out (test on a
  copy of the access settings, with an admin listed first).

## Placement (Foundation Kit)

The rule engine, the Checks panel and the folder checks are shared code and belong in
`foundationkit-libs` (`libs/tools/workflows/`, `libs/tools/checks/`), with a thin entry page per
site if needed. Each site keeps only its own content: the `/library/workflows` sheet, its
sign-off folders, its Request Publish rules and its roles. Adding a check type then reaches
every site at once.

## Suggested phases

1. Rule engine and Checks panel with the rule-based check types, `if it fails`, and the
   `request-publish` step opening Request Publish.
2. Request Publish set up on the site-modernization site, and authors moved to `basic_author`.
3. Sign-off sheets for `manual` steps, plus the DA permissions setup for one role.
4. "Check folder" in the Pages panel; Prepare menu "Run checks" item; `ai` step hand-off to
   Preflight.
5. Move shared code into Foundation Kit; optional fix-it actions.

## Open questions

- Should a page that matches no workflow be requestable at all? If not, every page needs a
  catch-all workflow (`applies to` empty).
- Should the request summary be required in the comment? Request Publish can require a
  comment with a minimum length; it can't check what it says.
- Do approvers ever need to publish without a request (urgent fixes)? With `basic_publish` they
  can, which is outside the workflow by design.
