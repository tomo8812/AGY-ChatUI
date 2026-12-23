# Actor acceptance gate

The required gate verifies the application's entry points with model and document
processes substituted only where determinism is necessary. A green report is
evidence for the checks below, not for real agy, real iPhone, or minimum RAM.

| ID | Actor sequence | Required layer |
| --- | --- | --- |
| C01 | Send with an attachment, observe the stream in both tabs, reload, continue | Chromium and WebKit |
| C02 | Restore A with B still queued; A succeeds, is cleared, or fails | Chromium and WebKit |
| C03 | Send A while composing new B; reject A or lose its acknowledgement | Chromium and WebKit |
| C04 | Approve and cancel from two tabs; reconcile terminal state after reconnect | Chromium and WebKit |
| C05 | Recover a session; a stale tab must not reset another tab's restored session | Chromium and WebKit |
| C06 | Receive a late child result while another turn is cancelled; replay original ownership | HTTP, WS, deterministic ACP |
| C07 | Finish agy while initial adoption or an already queued late-child projection is held; release ACP capacity for other chats, keep the same chat queued/cancelable, and preserve original artifact ownership | HTTP, WS, deterministic ACP |
| C08 | Start a chat, send, dismiss and confirm renaming, reload and retrieve it via history search | Chromium and WebKit |
| C09 | Write and attach independent drafts in two chats; switch, remove one pending attachment, and retain the other chat and sent history | Chromium and WebKit |
| C10 | Use multiline input, send, select a slash command, stop a turn, and continue | Chromium and WebKit |
| C11 | Dismiss then confirm deletion; check both tabs and the unrelated conversation | Chromium and WebKit |
| C12 | Observe the first native completion, stop the process before adoption, restart, and write the same path in a second turn | HTTP, WS, independent processes, real SQLite and files, deterministic ACP |
| C13 | Lose both acknowledgements after acceptance; reconcile or retry with the original ID, keep new text, show actionable refusals, and retain copyable recovery text if the owning chat is deleted | Chromium and WebKit |
| C14 | Preserve ordinary unsent text and files across refresh and account changes, keep attachments with their originating chat during in-flight switches, restore project context, handle storage refusal, and retain the partial answer and cancellation indicator | Chromium and WebKit |
| A01 | View an external artifact revision, reopen it, and compare the downloaded bytes | Chromium and WebKit |
| A02 | Show the winning revision in two Workspace tabs and reject a stale writer at the revision endpoint | Chromium and WebKit |
| A03 | Pin a target, receive a changed revision, and require reconfirmation before sending | Chromium and WebKit |
| A04 | Edit a project copy, change the original, explicitly reflect and check access boundaries | Chromium, WebKit, HTTP and real Streamable HTTP MCP |
| A05 | Save through the normal endpoint, interrupt the commit, restart, retry and restore history | HTTP, database and filesystem |
| A06 | Complete a native turn with one failed artifact and one successful sibling; keep the response complete and the warning visible after reload | Chromium and WebKit |
| W01 | Create and rename a project, refresh context, and dismiss or confirm project deletion without losing the chat | Chromium and WebKit |
| W02 | Upload and download a shared file, replace then delete it with confirmation, and leave a sibling file unchanged | Chromium and WebKit |
| W03 | Compare revisions, cancel and confirm restore, then reopen and verify bytes | Chromium and WebKit |
| W04 | Update project context from a second tab while the first awaits native approval; also cover queued work and a detached native child before refreshing | Chromium, WebKit, HTTP and deterministic ACP |
| S01 | Register, retry rejected native login, use product login, and revoke one or all sessions | Chromium and WebKit |
| S02 | Persist appearance and preferences, then complete authentication for a second account on a scrolled form without inheriting the first account's settings | Chromium and WebKit |
| S03 | Create an account as administrator while signup is closed; reject duplicate identity and verify member UI | Chromium and WebKit |
| S04 | Bootstrap a single admin, then enforce signup policy and active admin authorization without changing the bootstrapped owner | HTTP, SQLite |
| K01 | Create a global skill in Settings, edit it, select it via + in another chat, run the native slash command, and check deletion | Chromium and WebKit |
| K02 | Correct an invalid global MCP import, discover a local tool, select it from the composer, edit, disable, reload in a different chat, and remove | Chromium and WebKit |
| R01 | Stream a declarative answer, verify literal examples, and operate local and explicit actions | Chromium and WebKit |
| M01 | Change shared MCP configuration and observe fresh and restored ACP sessions | HTTP, WS, deterministic ACP |
| M02 | Select model and compatible effort before the first send; reopen the conversation with the same choices | Chromium and WebKit |
| M03 | Refresh usage through the UI and reopen it; keep native settings unchanged | Chromium and WebKit |
| P01 | Reach a document budget limit while normal chat/viewing continue; retry after release | Chromium, WebKit, HTTP and deterministic worker |
| U01 | Upgrade a released database, reopen its data and edit it without changing its IDs | HTTP, database and filesystem |
| U02 | Detect an update with unsent chat, project, whole-file request or pinned request work; survive a missing chunk, and release only drafts for an explicitly deleted chat | Chromium and WebKit |
| B01 | Open a chat when a required built-in cannot be prepared, read remediation, retain unsent input and native session identity, repair the cause, retry the same chat, and reload without restoring an already resubmitted draft | Chromium, WebKit, HTTP/WS, actual installed files and deterministic ACP |

Browser acceptance covers the normal entry point and visible outcomes. In the
Workspace this includes reading revisions, selecting a target, preserving
unsent requests, and explicitly restoring or reflecting a saved version.
Authenticated API, MCP, and document-worker tests exercise mutations,
conflicts, native file contents, and interrupted commits. Renderer-only
fixtures exercise layout and state that do not require an ACP conversation.

Begin each test title with `[ID] `; for multi-case IDs, keep the exact subcase titles in the matching layer of `requiredSubcases` in `scripts/check-acceptance-report.mjs`. Every tagged result in a required layer must pass
on the first attempt; a missing ID, skipped case, expected failure, or flaky
pass does not meet the gate. Tests retain their normal application commands
and reports. Locally:

```sh
npm --workspace=server test -- --reporter=default --reporter=json --outputFile.json=/tmp/agy-server-tests.json
node scripts/check-acceptance-report.mjs server /tmp/agy-server-tests.json
PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/agy-browser-tests.json \
  npx playwright test 'acceptance-.*\.spec\.ts' --project=pc-chromium --workers=1 --retries=0 --reporter=list,json
node scripts/check-acceptance-report.mjs browser /tmp/agy-browser-tests.json pc-chromium
```

Repeat the browser command with `iphone-webkit`. Use the Full Runtime and test
fixtures configured in the CI workflow for the real PPTX path. A browser
emulation run does not substitute for a physical iPhone.

## Release and deployment scenarios

| ID | Actor sequence | Expected outcome |
| --- | --- | --- |
| D01 | Build an actual production tarball, verify its SHA-256, install under a fresh temporary application directory, boot it, register, stop/start, and log in again | Build identity, static assets/PWA caching, and persistent account agree, without relying on the source checkout or contacting agy |
| D02 | Change the workflow topology or run a pull request, main push, manual dispatch, or failed check | Build and package smoke precede publication, both browsers and server must succeed, and only an explicitly enabled main deployment may reach the VM |
| D03 | Install or upgrade; wait for delayed startup; reapply an identical healthy release | Expected build is serving; runtime files update while app data/config survive; reapply does not restart a healthy same build |
| D04 | Present checksum mismatch, damaged archive or an incomplete release | No files are switched and no service restart occurs |
| D05 | Fail restart, never become ready, or respond healthy with the wrong build | Restore old managed files and restart the previously runnable release; on fresh install discard partial runtime and do not fabricate a predecessor |
| D06 | Apply runtime-only / no-restart or unchanged dependency lock | Keep local manifests or scripts where required, retain dependencies when applicable, and avoid unrequested restart |
| D07 | Timer selects a release, then the download, checksum or activation fails; compare with a release that does not exist | Candidate failure remains a failure; do not silently activate unverified Git fallback. An unavailable automatic bundle retains the documented fallback; a missing pinned tag does not |
| D08 | Apply selected release in a Git-backed install | The verified runtime is activated before advancing the source checkout; no production secret, real VM, or external service is needed in tests |
| D09 | Discover that no bundle exists, fail a Git fallback build, and rerun the timer; separately simulate release discovery failing | The active release remains intact, the legitimate fallback retries, and an unconfirmed absence never triggers a Git build |
| D10 | Publish a release, rerun the same version from the same commit, then request that version for another commit | Canonical assets and Git tag continue to identify one build; a conflicting publication fails without overwriting assets |
| D11 | Run the timer against an identical but stale live build, an identical healthy one, or a missing service | Repair stale activation; skip only healthy matching service; fail without modifying the installation if activation cannot be verified |

D01 boots an extracted production build through the real bundle installer on
loopback. D03–D08 exercise the actual shell entry points on private fixtures;
systemd, release downloads and outbound transport are controlled boundaries.
Package verification and the shell tests run on PRs. Actual SSH/Tailscale,
root provisioning, production dependencies, real provider login, Web Push
delivery, physical iPhone haptics and real agy remain separate checks.
Rollback restores managed application files, not an arbitrary SQLite schema
downgrade. The Linux full-runtime/strict sandbox and real-Office checks retain
their own evidence.

Foreground workspace adoption can recover from an abrupt process stop after the
native completion. Late-child projection fences new same-chat native prompts
once projection is admitted; this is not a guarantee against file changes
before a late native notification arrives, or of recovery after abruptly
stopping a detached worker during background-only projection.

When native turns overlap, an Artifact is attributed to a turn only with
native write evidence tied to that turn and matching the file bytes. Unattributed
changes remain in the chat workspace with no response owner. Receiving
a native permission request never causes ChatUI to synthesize another option
or update the user's native policy. If the requested approval cannot be
presented before startup, readiness fails with an explicit next action rather
than sending a fabricated cancellation. Approval presentation combines an ACP
tool-call update and approval request only within the same native session,
tool call, and owning turn. The card uses `toolSummary` when it is present;
remaining input keys and values stay as supplied. Structured locations and
diffs are shown only when AGY reports them; assistant-only content is not
exposed. Stopping a parent turn does not settle descendant approvals;
native withdrawal or the descendant's own cancellation does. The temporary
MCP compatibility exception evaluates only the native approval request, not
the prior tool data used for display. An interrupted project mirror remains
fenced after restart until an explicit refresh repairs it; the old native
session is not silently replaced.

## Coverage boundaries

The table covers distinct operator and user journeys, not every permutation.
Existing browser/contract suites still cover layout and zoom, viewer formats,
rich component combinations, targets, quotas, and versioning. The workflow
runs those separately so they are not counted twice as actor acceptance.

For a missed regression, preserve a failure on the affected behavior and a
pass after the fix. Do not skip a required case to turn the report green. C07
showed that the native completion event was held by artifact synchronization.
The separation now releases cross-chat ACP capacity immediately; the next
turn in the same chat cannot overwrite mutable workspace files while the
previous turn is still adopting them. This is a scheduler boundary, not a
guarantee against external edits on disk. The package smoke also exposed a
runtime build identity that disagreed with the release archive; packaged
identity now remains consistent with readiness and update detection.

## Local verification before the follow-up review fixes (base 284b5e8)

- The actor suite covered 30 distinct scenario IDs across browser and server
  layers. Both Chromium and emulated iPhone WebKit passed all 30 browser
  test cases, covering 25 required browser IDs in each. The server report
  passed all seven required server IDs.
- Full server run: 420 passed, six skipped; two of those six passed in a
  separate real-Chromium run with the required document runtime installed
  locally. The remaining four were three strict bwrap/Full Runtime cases
  and the Docker cgroup 1 GiB deployment test. The strict worker preflight
  reported that this runner rejects network namespace initialization.
- Deployment/CI-script tests: 23 passed. The actual packaged boot
  verification also passed, using locally staged document-skill fixtures.
  Production Tailscale, real systemd activation, and GitHub Actions itself
  were not exercised.

## Local verification after the follow-up review fixes

- Production type checks and build passed; the server report passed all ten
  required IDs, with 433 passing tests and six skips. Two of those skips passed
  separately using a real local Chromium document runtime.
- Chromium and emulated iPhone WebKit each passed 43 actor cases in the
  ordinary run. The real PPTX A01 case, omitted from that run pending Office
  setup, then passed in each browser with actual LibreOffice and file bytes.
  All 44 required case outcomes in each browser were validated against the
  manifest across the two reports, not claimed as a single CI run.
- All 38 deployment/publication/report tests passed. The actual package
  built with fetched document skills booted locally; its browser assets,
  stale-chunk 404, build identity and account across restart were checked.
- The legacy browser run passed 52 cases with 50 conditional skips
  (project-specific cases and cases requiring the separate Office fixture
  setup); it is not an additional set of actor-gate passes.
- Direct document-worker verification passed 38 real-file cases with no skips
  using native LibreOffice and the SmartArt fixture. Calc conversion runs alone
  before the parallel fixtures so concurrent native Office tests do not change
  the test outcome merely by contending for resources.
- Still separate: real agy, physical iPhone, real systemd/Tailscale VM,
  GitHub Actions itself, strict bwrap and the 1 GiB Docker measurement.
