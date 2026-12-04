# Creating or fixing a platform

The **only writable source** for site behavior is this Git checkout's `platforms/` directory. On a user's machine this repo is at `$HOME/.local/webhelm`; therefore a new platform's canonical path is **`$HOME/.local/webhelm/platforms/<slug>`**, never `skills/webhelm/platforms`, npm's `runtime/` directory, or the npm cache.

Start with `npx --yes webhelm@latest setup`, then `cd "$HOME/.local/webhelm"`. For an unsupported site use a slug of lowercase letters, numbers and hyphens (example: `example-site`). Create:

```text
~/.local/webhelm/platforms/example-site/
  manifest.yaml
  README.md
  actions/_inspect.mjs
  tests/inspect.test.mjs
```

Example `manifest.yaml`:

```yaml
platform: example-site
display_name: Example Site
status: unverified
last_verified: null
actions:
  inspect:
    path: actions/_inspect.mjs
    title: Inspect current page
    description: Return the current page URL and document title.
    tags: [Inspection]
    fields: {}
```

Example `actions/_inspect.mjs`:

```js
export default async function run({ helpers }) {
  const page = await helpers.page_info();
  return { ok: true, url: page.url, title: page.title };
}
```

Add tests in the new directory; `npm test` in this checkout discovers all `*.test.mjs` files automatically, including newly added platforms. Read existing Actions and the runtime's Browser Helpers contract before writing or running other Actions. Begin with harmless read-only operations; use caller-owned Sessions for real browser E2E, and never invent successful submission receipts. Add a human-readable README explaining the site's supported flows and verification state. Do not store passwords, cookies, user content, screenshots, or browsing logs in Git.

Verify `npx --yes webhelm@latest platform list` and `platform profile example-site`, run Actions tests and a real read-only Action through an owned Session. Then publish *reviewed* changes only to `lalalic/webhelm-actions` using `npx --yes webhelm@latest platform publish --message "feat(example-site): add inspector"`. This tests, commits only under `platforms/` and uses regular non-force Git push.

## Action contract (developer reference)

Each registered Action owns its metadata in `manifest.yaml` under
`actions.<name>`. Use `title`, `description`, `path`, up to three
`tags`, optional `credits` (default zero), and `fields`. Use an empty
`fields: {}` only for an Action that accepts no caller parameters.
Describe the real JSON config keys accepted by the Action and any delegated
helpers; do not infer them from old CLI flag names. For example:

```yaml
actions:
  search:
    path: actions/_search.mjs
    title: Search catalog
    description: Read matching items without changing the account.
    tags: [Research]
    fields:
      query:
        type: string
        description: Search text.
        required: true
        min_chars: 1
        max_chars: 120
      limit:
        type: integer
        description: Maximum results.
        minimum: 1
        maximum: 50
        default: 10
```

The same metadata is consumed by `webhelm platform run PLATFORM ACTION --help`,
`webhelm platform profile PLATFORM ACTION` (JSON), and the Advance dialog.
Keep field names, descriptions, defaults, enums, limits and required flags
consistent with the implementation. Supported existing field conventions:
string (`min_chars`, `max_chars`), string_list (`max_count`,
`max_chars_each`, `max_total_chars`), enum (`values`), integer
(`minimum`, `maximum`), boolean (`strict: true` to enforce type), file,
number and object. `notes` documents conditional input requirements;
`media` declares format, size, duration, image-count and mode constraints.
The generic validator enforces required fields, string/list bounds, enums,
integer ranges, opt-in strict booleans and image counts. It does not fill
defaults, reject unknown keys, check all media formats/sizes/durations,
validate arbitrary nested object schemas, or authorize side effects.
Keep conditional validation, media integrity and publish authorization in
the Action. Never treat documentation as authorization.

Publishing constraints live under `actions.post.fields` and
`actions.post.media`. Existing platform-level fields/media remain YAML
aliases during the migration for older Runtime and profile callers. They
must not become independently maintained copies. The Runtime resolves
the selected local/Official/Public Action before reading its contract;
a local override must document its own behavior.

After adding or changing metadata, regenerate the derived public preview:

```sh
python3 -m pip install pyyaml  # maintainer development environment only
python3 platforms/_generate_catalog.py
python3 platforms/_generate_catalog.py --check
npm test
webhelm platform run example-site inspect --help
webhelm platform profile example-site inspect
```

The preview index is data only; do not store credentials, user content,
local paths containing secrets, or executable examples in it. Test the
manifest, generated index, input validation and real browser behavior.
No additional Action execution is necessary to read Action help.

## Browser helpers

Use the semantic helpers injected by Runtime. Raw CDP is no longer an Action
helper. Use `type_text`, `press_key`, `goto_url`, `upload_file` (including
multiple files, unambiguous deep input search and optional SHA-256),
`activate_tab`, `add_init_script`, `list_frames` and `js_in_frame`
instead of direct protocol commands. Do not bypass Session/Tab Group policy.
If a general capability is missing, extend the Runtime's semantic API or use
a reviewed, locally installed user helper for bounded diagnostics. See
[Browser helper development](https://github.com/lalalic/webhelm/blob/main/docs/browser-helpers.md).
Normal Actions must not depend on optional local modules being installed.

## Optional durable queue integration

Actions execute directly by default. To opt in to a durable queue, create `platforms/<slug>/queues/<queue-name>.mjs` (one Policy module per Queue). WebHelm daemon automatically discovers and watches this directory; **do not add a queue key to the manifest** or write a site-specific queue worker in Runtime.

```js
export default {
  group: action => action.thread_id,  // FIFO partition
  title: action => action.message.slice(0, 52), // Queue UI title
  action: 'new-turn',                // manifest.actions key for delivery
  validate: 'validate_new_turn_ready', // manifest.actions key, read-only readiness gate
  // Optional: url(action), merge(previous, incoming), execute(action),
  // concurrency, intervalMs, retries (default 1 additional attempt; use 0 when unsafe).
};
```

`validate` is **another Platform Action**: return `true` only when the next queued Action can safely start, otherwise `false` to wait and check again. It does not validate the input schema, perform delivery, or confirm the previous send. Each Action performs its own input and immediate pre-send validation. The queued execution calls the same `action` module as direct execution through the ordinary Platform Runner.

Optional `merge(previous,incoming)` runs **at enqueue time** under WebHelm's durable transaction. Only the last unclaimed, unleased QUEUED record in the same `group` is eligible, and only when both requests have `mergeable:true`. Return a merged Action config or `null` to keep separate. Preserve compatible content, attachments, idempotency and context. Claimed/SENDING/SENT/FAILED items must never merge. WebHelm persists and schedules the queue; the Policy does not own SQLite or Sessions.

The authoritative implementation contract is [Queue integration](https://github.com/lalalic/webhelm/blob/main/docs/QUEUE_INTEGRATION.md); test both the Policy and the read-only readiness Action with mocked Sessions, then verify site behavior in an owned browser Session before publishing.


### Mandatory real ChatGPT Action regression (MVP1–3)

After **every change** to a ChatGPT Action, helper, `manifest.yaml`, Queue Policy,
readiness gate or WebHelm Runner that affects delivery, run the **real Chrome**
acceptance gate on a fresh test Thread, not only `npm test` mocks:

```sh
WEBHELM_MVP_ALLOW_SEND=1 npm run test:e2e:chatgpt-mvps
```

Run this from the WebHelm **Runtime** checkout against the installed live daemon.
It sends four deliberate test prompts: MVP1 `new-thread`, MVP2 direct `new-turn`
on that Thread, then MVP3 two separate non-mergeable `new-turn` Queue items on
that **same Thread**. Both Queue items must be persisted as `SENT` in FIFO order,
with `send-clicked` receipts; all owned Sessions must be released. The gate
fails closed if the live daemon still uses a legacy queue or is offline.
The script requires explicit `WEBHELM_MVP_ALLOW_SEND=1` authorization and saves
a sanitized evidence JSON under the local temporary directory (never Git).
**No merge, push, live or clean until all three pass after the final code change.**
An optional `--isolated-manual-queue` exercises the real generic queue engine
through a live browser for diagnosis only; it does **not** count as passing the
live daemon Queue MVP3.

## Optional login heartbeat (only for platforms that need it)

A platform does **not** need a heartbeat merely because its browser session is
persistent. Only implement this when the website requires periodic activity or
supports an explicit logged-in readiness check. WebHelm users enable the site
from the Extension popup on a leased HTTPS tab; the registration survives the
tab's Session release and lives with the managed Chrome profile.

If needed, add the following to `manifest.yaml` (the `url_patterns` must match
that HTTPS website's origin):

```yaml
url_patterns:
  - https://creator.example.com/*
actions:
  heartbeat: actions/_heartbeat.mjs
keep_alive:
  action: heartbeat
  interval_minutes: 30
  url: https://creator.example.com/
```

`interval_minutes` must be 5–1440. The URL must use the same HTTPS origin and
must not contain secrets, userinfo, query parameters, or fragments. This is
an **opt-in** Platform feature; do not add a generic heartbeat to every site.

Implement `actions/_heartbeat.mjs` as a **read-only** Action using existing
WebHelm `helpers`. Return one of these exact results:

- `{status:'alive'}`: authenticated state verified by a platform-specific signal
- `{status:'login_required'}`: a platform-specific login-required signal was found
- `{status:'unknown'}`: no reliable authentication evidence was available

Do not treat a successfully loaded web page as proof of login, auto-submit
credentials, bypass 2FA/CAPTCHA, expose cookie values, or perform writes just
to extend a login. The Runtime owns scheduling, timeout handling, temporary
Session cleanup, and Extension UI status. Test both signed-in and signed-out
cases in an owned browser Session before claiming live authentication verification.
