import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Acceptance cases belong to both browser projects unless explicitly moved
// into the real-server contract suite. Opt-in real-device runs are separate.
export const required = {
  browser: [
    'C01', 'C02', 'C03', 'C04', 'C05', 'C08', 'C09', 'C10', 'C11', 'C13', 'C14',
    'A01', 'A02', 'A03', 'A04', 'A06', 'W01', 'W02', 'W03', 'W04',
    'S01', 'S02', 'S03', 'K01', 'K02', 'M02', 'M03', 'R01', 'P01', 'U02', 'B01', 'T01',
  ],
  server: ['C06', 'C07', 'C12', 'A04', 'A05', 'W04', 'S04', 'M01', 'P01', 'U01', 'B01', 'T01'],
};

// Layer-specific expectations: each distinct branch must be present in the
// report, not merely one passing test bearing the same scenario ID.
export const requiredSubcases = {
  browser: {
    T01: [
      'a user reserves a prompt from the task panel and cancels only the reservation',
      'pre-admission restart and duplicate client request produce a single native turn',
      'another account cannot list, cancel, or reserve against someone else’s chat',
      'switching login in the browser cannot expose another account or settle an old receipt',
      'a new draft without a chat never chooses an unrelated reservation target',
      'switching chats preserves the reservation draft and its original target',
      'an admitted scheduled turn still waits for the native permission decision',
      'a lost reservation receipt is retried without duplicating the scheduled task',
      'a deleted reservation target does not lock a user into an unknown receipt',
      'an old scheduled prompt does not follow a switched AGY account',
    ],
    B01: [
      'failed built-in startup preserves draft through real-time recovery and retries the same chat',
      'an unsuccessful first send keeps the new chat and does not enqueue until ready',
      ...['BUILTIN_RULES_UNAVAILABLE', 'BUILTIN_SKILLS_UNAVAILABLE'].map((code) =>
        `${code} keeps an existing chat draft and retries without reset`),
    ],
    C02: ['send', 'clear', 'reject'].map((outcome) =>
      `recovery queue keeps two text+attachment groups distinct after ${outcome}`),
    C03: [
      'rejected in-flight send preserves fresh draft and recovers the original with its attachment',
      'a lost accepted response is replayed with the same id and persists one turn',
    ],
    C04: [
      ...['approve-first', 'cancel-first'].map((order) =>
        `two tabs converge after ${order}, stale competing rejection and reconnect`),
      'legacy pending permission metadata cannot create a ChatUI-only always-allow choice',
      'native permission choices retain supplied IDs and there is no ChatUI cancel choice',
      'native permission withdrawal clears both tabs without selecting an option or stopping the turn',
      'an empty approval has no invented choice and the separate stop preserves the native outcome',
      'sparse approval keeps native edit details across reload without exposing private blocks',
      'sparse approval respects explicit empty collections and isolates parent and child tool IDs',
      'parent stop preserves child approvals until their own outcomes',
      'observed native file and command inputs remain readable without inventing descriptions or diffs',
    ],
    C13: [
      'two lost accepted responses reconcile through the authoritative committed receipt',
      'unavailable receipt keeps same id, original attachment, and new draft across chat switches',
      'unresolved receipt survives browser reload and explicit retry never creates another message',
      'deleting the chat in another tab retains the unresolved request text but disables replay',
      ...['SESSION_RESTORE_FAILED', 'AGY_AUTH_REQUIRED', 'ATTACHMENT_PREPARE_FAILED'].map((code) =>
        `explicit retry shows ${code} and preserves the original id`),
    ],
    C14: [
      'unsent text and attachment survive reload, and confirmed send clears only that chat draft',
      'a first attachment keeps the unsent chat reachable after reload without mixing account drafts',
      'blocked draft storage requests a leave warning while preserving live input',
      'cancelling a partial streamed answer keeps its content and cancellation status after reload',
      'switching drafts during chat creation keeps the first attachment with its original chat',
      'switching drafts during attachment upload keeps the first attachment with its original chat',
      'a new project draft keeps its project on reload and never silently sends into a deleted project',
      'failed first send with a created chat recovers the original project without replacing the new draft',
      'failed first send with no created chat recovers the original project without replacing the new draft',
      'recovery swap retains both text and attachments across reload and refuses a denied write',
    ],
    R01: [
      'renders streamed ACP declarations, requires confirmation for effects, and reopens the saved answer',
      'progressively updates bar and pie charts without exposing ACP declarations',
    ],
    A01: [
      'source and grid: chat link, edit, save, reopen, and download the same revision',
      'page: edit a slide through the chat-link Workspace and reopen/download revision 2',
    ],
    U02: [
      'a retired viewer chunk contains its error, keeps an off-chat draft, and permits safe recovery after the draft is cleared',
      'a dirty project editor is kept open until the actor saves, before automatic update',
      'a dirty Workspace is kept open while an update waits and saves the actual edited file',
      'an unsaved pin instruction survives a pending update until the request is saved',
      'cancelling deletion keeps another chat draft protected, while acknowledged deletion releases that draft',
    ],
  },
  server: {
    T01: [
      'a scheduled prompt already received by ACP is never redelivered after SIGKILL',
      'shutdown joins an admitted wake starting a real child and never sends its prompt after stop',
    ],
    B01: [
      'reports missing packaged skills at creation and reload, and admits the same chat after repair',
      'does not launch with an invisible rule or overwrite neighboring rules; retry restores the same native session',
      'returns unsent input when the queued first turn cannot assemble the built-in MCP',
      'guards session reset against stale session IDs and retains the old ID on failed replacement',
      'a second tab can read native approval while changed external MCP settings wait for idle',
      'refuses a chat without native HTTP MCP support until the runtime can supply all built-ins',
      'rechecks the registration generation immediately before sending to native ACP',
      'forwards only native permission choices without rewriting settings',
      ...['initialize', 'session/new', 'session/load', 'session/resume', 'session/set_config_option'].map((phase) =>
        `bounds a stalled ${phase}, releases the child, and allows retry without discarding the saved session`),
    ],
    C07: [
      'ACP completion frees capacity across chats while same-chat writes wait for workspace ownership',
      'artifact-only failure is observable without rewriting successful ACP status',
      'deletion fences a completed turn’s pending workspace and never starts queued prompts for the deleted chat',
      'late child workspace projection keeps same-chat overwrite queued and cancelable',
      'a projector admitted during worker preparation fences the next native prompt and cancellation',
      'an older native child projects its own write while the new turn awaits approval; unproven files stay unowned',
      'a delayed child projector never attaches bytes that the newer native turn overwrote',
      'a location-only child completion cannot claim bytes the newer native turn already wrote',
    ],
    C12: [
      'a stranded journal fails closed and returns already queued input for recovery',
      'a paused ACP turn cannot claim another tab’s managed upload or edit as generated output',
      'restart replays overlap ownership conservatively from the durable workspace handoff',
      ...[0, 1].map((count) =>
        `recovers a native-completed workspace after abrupt process death with ${count} adopted files`),
    ],
    A05: [
      ...['after_T2', 'after_T4'].map((stage) =>
        `an ordinary HTTP save interrupted ${stage} restarts, retries exactly once, and restores history`),
      'saving normally triggers retention while the current artifact stays readable',
    ],
    W04: [
      ...['queued', 'detached child'].map((phase) =>
        `project refresh preserves a ${phase} native job and succeeds after it settles`),
      'a second tab cannot reopen the old ACP session during an in-flight project refresh',
      'project refresh awaits a late background workspace projector without stopping native ACP',
      ...['invalid built-in skills', 'an Artifact MCP binding failure', 'native ACP replacement rejection'].map((cause) =>
        `project refresh retains the old session and history after ${cause}`),
      'a failed first project snapshot cannot become ready without completing the project refresh',
      'a partially copied project mirror cannot reach the old native session before explicit refresh recovery',
      'a current-project duplicate acknowledges only a ready live session without disturbing approval',
    ],
    S04: [
      'two registration connections use the committed bootstrap state and only one account is the initial admin',
      'closed signup boots once; account creation then requires an authorized admin session',
      'a refused registration discards provisional directories without ever granting built-in permissions',
    ],
  },
};

function* browserCases(suite, project) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      if (test.projectName !== project) continue;
      const attempts = test.results ?? [];
      yield {
        title: spec.title,
        passed: test.expectedStatus === 'passed' && attempts.length === 1
          && attempts[0].status === 'passed' && attempts[0].retry === 0,
        evidence: attempts.map((a) => a.status).join(', ') || 'not executed',
      };
    }
  }
  for (const child of suite.suites ?? []) yield* browserCases(child, project);
}

function* serverCases(report) {
  for (const file of report.testResults ?? []) {
    for (const test of file.assertionResults ?? []) {
      yield { title: test.title, passed: test.status === 'passed', evidence: test.status };
    }
  }
}

export function auditAcceptanceReport(layer, report, project) {
  if (!Object.hasOwn(required, layer)) throw new Error('Expected layer: browser or server');
  if (layer === 'browser' && !['pc-chromium', 'iphone-webkit'].includes(project)) {
    throw new Error('Expected browser project: pc-chromium or iphone-webkit');
  }
  const cases = layer === 'browser'
    ? Array.from(browserCases(report, project))
    : Array.from(serverCases(report));
  const errors = [];
  for (const id of required[layer]) {
    const marker = `[${id}]`;
    const matched = cases.filter(({ title }) => title?.startsWith(`${marker} `));
    const subcases = requiredSubcases[layer][id];
    if (subcases) {
      const expected = new Set(subcases.map((subcase) => `${marker} ${subcase}`));
      const counts = new Map();
      for (const { title } of matched) {
        counts.set(title, (counts.get(title) ?? 0) + 1);
        if (!expected.has(title)) errors.push(`${title}: unlisted subcase`);
      }
      for (const title of expected) {
        const count = counts.get(title) ?? 0;
        if (count !== 1) {
          errors.push(`${title}: expected exactly once in ${project ?? layer} report, found ${count}`);
        }
      }
    } else if (matched.length !== 1) {
      errors.push(`${marker} Expected exactly one case in ${project ?? layer} report, found ${matched.length}`);
    }
    for (const test of matched) {
      if (!test.passed) errors.push(`${test.title}: ${test.evidence}; expected a first-attempt pass`);
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , layer, reportPath, project] = process.argv;
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const errors = auditAcceptanceReport(layer, report, project);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`Acceptance: all ${required[layer].length} scenario IDs passed (${project ?? layer})`);
  }
}
