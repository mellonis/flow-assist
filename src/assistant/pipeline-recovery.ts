// The pickup sweep: a pipeline run whose daemon died is resumed from the claim it left,
// never from a guess. The predicate is the run's own record — a dedupe claim whose
// source is one of the pipeline lanes, whose runs-ledger row carries NO verdict, and
// whose session file exists, is not closed and has declared nothing. The claim is the
// durable pointer: a hard process exit may leave no ledger row at all, and the claim
// still names the session.
//
// Recovery re-installs what a session file does not keep: the agent file's block and its
// reaction rules, and the leash re-shrunk to `min(the file's mode, agents.maxAuto)`. A
// file whose bytes no longer match the hash the claim recorded is held out by name — the
// run is never auto-started over instructions nobody accepted. A run a person took over
// and ended has a `cancelled` or `outcome` verdict and is never a candidate; one whose
// person simply left is recovered like any other and keeps `handedBack`.
//
// The sweep runs at daemon boot and is the client's poke after a crash re-open
// (`pipelineRecover`). It never resumes a session a live conversation in this daemon
// already holds — the record-first stamp and the live check are the twin law — and it
// records a run it cannot resume with a named failure row rather than leaving the claim
// in silent limbo.
import { fillPrompt } from './agent-file.js';
import { findAgents, resolveAgent, type FoundAgent, type PluginAgentSource } from './agent-find.js';
import { findScopes } from './scope-find.js';
import { scopeChainOf } from './scope-resolve.js';
import { ReactionPolicy } from './agent-rules.js';
import { agentLeash } from './agent-start.js';
import { agentTrusted } from './agent-trust.js';
import { askResult } from './ask.js';
import type { AutoMode } from './auto.js';
import type { ChatMessage } from './agent.js';
import { pipelineWritePolicy, type ConfirmPolicy } from './confirm-policy.js';
import type { Conversation } from './conversation.js';
import { readJournal, type JournalEvent } from './journal.js';
import { roleStart } from './model-roles.js';
import type { ConversationRegistry } from './registry.js';
import { appendRun, markDedupeRecovered, readDedupeSnapshot, readRuns, readRunsInWriteOrder, type DedupeRecord } from './runs-ledger.js';
import { redactSecrets } from './secrets.js';
import { acquireLock, journalPath, listSessions, loadSession, releaseLock, sessionFingerprint, type SessionInfo } from './sessions.js';
import type { PipelineLaunchSpec, PipelineRecoverOutcome, PipelineSource, RunRow } from '../server/protocol.js';

// The message a resumed run reads after its history. It speaks in the daemon's own voice
// (`origin: 'pipeline'`), says what happened and what is owed: the outcome declaration.
export const RECOVERY_MESSAGE = 'This run was interrupted before it declared its outcome — the daemon is resuming it. Continue the work from where it stopped and declare how it ended with set_outcome (status done or failed) when it is finished.';

// What a resumed run's history says when a call was waiting at the crash and nobody
// answered. A question and a write get their own words: neither is consent, and the model
// must not fill in the answer it wanted.
const NO_ANSWER_WRITE = 'DECLINED: no answer came before the run was interrupted — the call did not run, and it is not consented.';
const NO_ANSWER_QUESTION = askResult({ questions: [], index: 0, drafts: [], answers: [], done: true, cancelled: true });
// A call whose kind is not a y/n-guarded write and not a question: a read, or one whose
// consent flag the record no longer carries. It says only what is known — the result is
// missing, so nothing may be assumed about whether the call ran.
const INTERRUPTED_UNKNOWN = 'ERROR: the run was interrupted before this call returned — do not assume it ran.';

// What one recovered run hands the driver: the pieces a launch would have made, read
// from the claim and the session file.
export interface RecoveryRun {
  claim: DedupeRecord;
  sessionId: string;
  conversation: Conversation;
  agent: FoundAgent;
  spec: PipelineLaunchSpec;
  startedAt: string;
  deferrals: { at: string; reason: string }[];
  handedBack: boolean;
  caughtUp: boolean;
}

export interface RecoverySweepDeps {
  registry: ConversationRegistry;
  config: () => Record<string, unknown>;
  services: () => Record<string, unknown>;
  // The host has begun its one ordered shutdown: a sweep resumes nothing into a brain
  // that is going, and says so by name.
  closed: () => boolean;
  // How many rows a source's ledger keeps (`pipelines.keepRuns`): the sweep's named
  // failure rows are bounded like the driver's own.
  keepRuns: () => number;
  log: (line: string) => void;
  // A session this daemon already holds — a live run, a person's takeover, a run another
  // claim is resuming in this same sweep. The twin law: never drive it twice.
  isLive: (sessionId: string) => boolean;
  // Begin the drive: the caller owns the driver's state and turn loop.
  start: (run: RecoveryRun) => void;
}

// The source lanes recovery owns. A person's ordinary chat has no claim at all, so the
// claim's own source is the whole boundary: only a pipeline's `person`/`schedule:`/
// `event:`/`plugin:` claim is ever a candidate.
const PIPELINE_LANE = (sourceKey: string): boolean =>
  sourceKey === 'person' || sourceKey.startsWith('schedule:') || sourceKey.startsWith('event:') || sourceKey.startsWith('plugin:');

// A claim's sourceKey back to the source the driver's messages name. The ledger keeps one
// id per source; the drive needs the label only, never a new claim.
function sourceOf(sourceKey: string): PipelineSource {
  if (sourceKey === 'person') return { kind: 'person' };
  if (sourceKey.startsWith('schedule:')) return { kind: 'schedule', id: sourceKey.slice('schedule:'.length) };
  if (sourceKey.startsWith('plugin:')) return { kind: 'plugin', plugin: sourceKey.slice('plugin:'.length) };
  const rest = sourceKey.slice('event:'.length);
  const at = rest.indexOf(':');
  return { kind: 'event', plugin: at < 0 ? rest : rest.slice(0, at), key: at < 0 ? '' : rest.slice(at + 1) };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// The agent file a claim names, re-read now: the same bytes it claimed and the bytes the
// person's record accepts. A record with neither field, a file that vanished, a file that
// changed — each is a named hold-out, never a run on instructions nobody accepted.
function recoveredAgent(claim: DedupeRecord, cwd: string | null, deps: RecoverySweepDeps): { agent: FoundAgent; policy: ConfirmPolicy; mode: AutoMode } | { refused: string } {
  if (!claim.agentFile || !claim.agentHash) {
    return { refused: `pipelineRecover: the record for dedupeKey ${claim.dedupeKey} names no agent file hash — the run is held for the person's attention, never auto-run` };
  }
  const found = findAgents({
    config: deps.config() as Parameters<typeof findAgents>[0]['config'],
    cwd,
    plugins: (deps.services() as { agentPlugins?: () => PluginAgentSource[] }).agentPlugins?.() ?? [],
  });
  const hit = resolveAgent(claim.agentFile, found);
  if (!hit.ok) {
    return { refused: `pipelineRecover: unknown agent file ${claim.agentFile} for dedupeKey ${claim.dedupeKey} — ${hit.message}` };
  }
  const agent = hit.agent;
  // The scope files the file's `scope:` resolves through now: the record covers them
  // beside the agent file's own hash.
  const chain = scopeChainOf(agent, findScopes({
    config: deps.config() as Parameters<typeof findAgents>[0]['config'],
    cwd,
    plugins: (deps.services() as { agentPlugins?: () => PluginAgentSource[] }).agentPlugins?.() ?? [],
  }));
  if (agent.hash !== claim.agentHash || !agentTrusted({ ...agent, scopes: chain })) {
    return { refused: `pipelineRecover: the agent file @${agent.id} changed since the run claimed it (recorded hash ${claim.agentHash}, the file now ${agent.hash}) — the run is held for the person's attention, never auto-run` };
  }
  // The same leash and the same write policy a launch gives the run: a recovered run is
  // the same run, resumed, never a wider or narrower one.
  const mode = agentLeash(agent.auto, deps.config());
  const policy: ConfirmPolicy = pipelineWritePolicy(agent.writes, mode, (line) => deps.log(line));
  return { agent, policy, mode };
}

// What an interrupted turn leaves in the model's history: the calls the session file
// never got. The daemon saves the api at a turn's end, so the running turn's calls are
// absent from it while the JOURNAL has each `call-start`. The newest call-start whose id
// the api does not hold is the one that was waiting; recovery puts it and its no-answer
// result in the model's history FIRST — a dismissed question, a declined write — so the
// recovered turn neither re-hangs nor mistakes silence for consent. A tail the api does
// carry is closed the same way as a fallback.
export function closeInterruptedAsk(c: Conversation, journalFile: string | null): void {
  const api = c.api as ChatMessage[];
  if (journalFile) {
    const pending = interruptedCall(readJournal(journalFile) ?? [], api);
    if (pending) {
      const name = String(pending.name ?? 'tool');
      // What the tool would have returned: a question nobody answered, a write nobody
      // consented to, anything else interrupted with its result unknown.
      const content = name === 'ask_user'
        ? NO_ANSWER_QUESTION
        : pending.confirm === true
          ? NO_ANSWER_WRITE
          : INTERRUPTED_UNKNOWN;
      api.push(
        { role: 'assistant', content: '', tool_calls: [{ id: pending.id, type: 'function', function: { name, arguments: argsOf(pending.args) } }] },
        { role: 'tool', tool_call_id: pending.id, content },
      );
      return;
    }
  }
  closeDanglingTail(c);
}

// The call of the turn that was open when the process died. The daemon saves the api at
// a turn's end, so the running turn's call is absent from it while the JOURNAL has its
// `call-start`. A clean exit unwinds that turn and journals its `end` with
// `stopped: 'exit'`; the open turn's calls stand between that end and the previous one.
// A hard kill leaves no such end and the open turn's calls follow the last `end`. Rows a
// restored session adds after the crash (an auto-mode note) are outside both.
function interruptedCall(events: readonly JournalEvent[], api: readonly ChatMessage[]): { id: string; name?: unknown; args?: unknown; confirm?: unknown } | null {
  let crashEnd = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.t === 'end' && events[i]!.stopped === 'exit') { crashEnd = i; break; }
  }
  const stop = crashEnd >= 0 ? crashEnd : events.length;
  let from = 0;
  for (let i = stop - 1; i >= 0; i--) {
    if (events[i]!.t === 'end') { from = i + 1; break; }
  }
  for (let i = stop - 1; i >= from; i--) {
    const ev = events[i]!;
    if (ev.t !== 'call-start' || typeof ev.id !== 'string' || !ev.id) continue;
    if (hasCall(api, ev.id)) continue;
    return { id: ev.id, name: ev.name, args: ev.args, confirm: ev.confirm };
  }
  return null;
}

const hasCall = (api: readonly ChatMessage[], id: string): boolean =>
  api.some((m) => Array.isArray(m.tool_calls) && (m.tool_calls as Array<{ id?: unknown }>).some((call) => String(call.id) === id));

const argsOf = (args: unknown): string => (typeof args === 'string' ? args : JSON.stringify(args ?? {}));

// The api's own dangling tail: a call whose result never arrived. Only the trailing
// call/result region is repaired; older half-pairs are the history the session kept and
// `apiHistory` already guards.
function closeDanglingTail(c: Conversation): void {
  const api = c.api as ChatMessage[];
  const callIds = (m: ChatMessage): string[] =>
    Array.isArray(m.tool_calls) ? (m.tool_calls as Array<{ id?: unknown }>).map((call) => String(call.id)) : [];
  let start = api.length;
  while (start > 0 && (api[start - 1]!.role === 'tool' || callIds(api[start - 1]!).length)) start -= 1;
  if (start === api.length) return;
  const answered = new Set(api.slice(start).filter((m) => m.role === 'tool').map((m) => String(m.tool_call_id)));
  for (const m of api.slice(start)) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const call of m.tool_calls as Array<{ id?: unknown; function?: { name?: unknown } }>) {
      const id = String(call.id);
      if (answered.has(id)) continue;
      // The api keeps a call's name and arguments, never the journal's `confirm` flag, so
      // this tail cannot say whether the call was a write. A question keeps its dismissal;
      // anything else gets the honest "we do not know it ran", never a false "declined".
      const content = String(call.function?.name ?? '') === 'ask_user' ? NO_ANSWER_QUESTION : INTERRUPTED_UNKNOWN;
      api.push({ role: 'tool', tool_call_id: id, content });
      answered.add(id);
    }
  }
}

// The sweep. It reads the claims once, skips every live session and every key whose
// ledger already carries a verdict, and resumes the rest: record-first (the claim is
// stamped before the drive), then the driver's own loop. A candidate it cannot resume is
// either held out by name (returned as a refusal, left open for the person) or closed
// with a named failure row (a session that has no file, one that was cleared, one that
// already declared its outcome before its row landed).
export function recoverPipelines(deps: RecoverySweepDeps): PipelineRecoverOutcome {
  // The host is closing: a run resumed now would start a turn nothing drives and no
  // record would attest. The sweep says so in its own words rather than claiming work.
  if (deps.closed()) return { refused: 'pipelineRecover: the daemon is stopping — no run is resumed into a brain that is shutting down' };
  const snapshot = readDedupeSnapshot();
  if (snapshot.unreadable) {
    return { refused: 'pipelineRecover: the dedupe registry cannot be read — a sweep refuses rather than recover what it cannot see' };
  }
  const claims = snapshot.records.filter((record) =>
    record.runKey === undefined && PIPELINE_LANE(record.sourceKey)
    && typeof record.sessionId === 'string' && record.sessionId.length > 0);
  if (!claims.length) return { ok: true, recovered: [] };
  const root = deps.registry.sessionRoot();
  if (!root) {
    return { refused: 'pipelineRecover: sessions are not saved here (no sessions directory) — nothing can be resumed from disk' };
  }

  const recovered: string[] = [];
  const agents: Record<string, string> = {};
  const heldOut: string[] = [];
  const running = new Set<string>();
  const sessions = new Map(listSessions(root).map((info) => [info.id, info]));
  const rowsBySource = new Map<string, RunRow[]>();
  const writeOrderBySource = new Map<string, RunRow[]>();
  const rowsOf = (sourceKey: string): RunRow[] => {
    let rows = rowsBySource.get(sourceKey);
    if (!rows) { rows = readRuns(sourceKey); rowsBySource.set(sourceKey, rows); }
    return rows;
  };
  const writeOrderOf = (sourceKey: string): RunRow[] => {
    let rows = writeOrderBySource.get(sourceKey);
    if (!rows) { rows = readRunsInWriteOrder(sourceKey); writeOrderBySource.set(sourceKey, rows); }
    return rows;
  };
  // A sweep's own appends (and the trim they run) move the window and the keys' rows: a
  // later claim in the same sweep reads the ledger as it is now, never the snapshot the
  // sweep started from.
  const forgetRows = (sourceKey: string): void => {
    rowsBySource.delete(sourceKey);
    writeOrderBySource.delete(sourceKey);
  };
  const keep = deps.keepRuns();
  const record = (row: RunRow): void => {
    try {
      appendRun(row, keep);
      forgetRows(row.sourceKey);
      deps.log(`pipeline ${row.dedupeKey}: ${row.summary ?? row.verdict ?? 'open'}`);
    } catch (e) {
      deps.log(`pipeline ${row.dedupeKey}: the runs ledger could not be written: ${redactSecrets(messageOf(e))}`);
    }
  };
  // A row the sweep writes takes the sweep's own stamp as `startedAt`, so the ledger's
  // newest-first order puts the closing verdict above the crash row it closes; the crash
  // row keeps the run's original start.
  const named = (claim: DedupeRecord, prior: RunRow | undefined, summary: string, verdict: RunRow['verdict']): void => {
    const at = new Date().toISOString();
    record({
      sourceKey: claim.sourceKey,
      dedupeKey: claim.dedupeKey,
      startedAt: at,
      endedAt: at,
      verdict,
      summary,
      deferrals: prior?.deferrals ?? [],
      ...(prior?.caughtUp ? { caughtUp: true } : {}),
      ...(prior?.handedBack ? { handedBack: true } : {}),
      ...(claim.pipeline ? { pipeline: claim.pipeline } : {}),
    });
  };
  // The ledger can swear a claim's run is still open only while its window reaches the
  // claim: an open row of the key is the attestation itself. With none, the window reaches
  // back only to its earliest KEPT row in APPEND order — `appendRun` keeps a suffix of the
  // writes, so if that row's real append moment is not newer than the claim, every row
  // written after the claim is still kept, and the key's silence means it never had one.
  // The append moment is the row's `endedAt`; `startedAt` is when the run LAUNCHED, and a
  // long run appends its row near the end under that old stamp, so it cannot say where the
  // window begins. A row whose append moment cannot be read is doubt: doubt holds out by
  // name — never auto-run, never auto-released.
  const ledgerAttests = (claim: DedupeRecord, openRows: readonly RunRow[]): boolean => {
    if (openRows.length) return true;
    const rows = writeOrderOf(claim.sourceKey);
    if (!rows.length) return false;
    const appendedAt = rows[0]!.endedAt === undefined ? NaN : Date.parse(rows[0]!.endedAt);
    const claimedAt = Date.parse(claim.at);
    return Number.isFinite(appendedAt) && Number.isFinite(claimedAt) && appendedAt <= claimedAt;
  };

  for (const claim of claims) {
    const sessionId = claim.sessionId;
    // A session this daemon already holds is at work or in a person's hands: nothing is
    // owed, but a sweep never drops a candidate in silence.
    if (running.has(sessionId) || deps.isLive(sessionId)) {
      deps.log(redactSecrets(`pipeline ${claim.dedupeKey}: not a candidate — session ${sessionId} is live in this daemon`));
      continue;
    }
    // One key's rows: a verdict anywhere means the work finished, and the next claim in
    // the registry is not a second run of it. The newest open row is the one whose
    // deferrals and stamps the resumed run keeps.
    const keyRows = rowsOf(claim.sourceKey).filter((row) => row.dedupeKey === claim.dedupeKey);
    if (keyRows.some((row) => row.verdict !== undefined)) continue;
    const prior = keyRows[0];

    const info: SessionInfo | undefined = sessions.get(sessionId);
    if (!info) {
      named(claim, prior, `error: the run's session ${sessionId} has no file — nothing to resume`, 'cancelled');
      continue;
    }
    const fingerprint = sessionFingerprint(info.dir, sessionId);
    const session = loadSession(info.dir, sessionId);
    if (!session) {
      named(claim, prior, `error: the run's session ${sessionId} cannot be read — nothing to resume`, 'cancelled');
      continue;
    }
    // A session the person cleared is their word: the run is closed, never resurrected.
    if (session.closed) {
      named(claim, prior, 'cancelled: the session was cleared before the run declared its outcome', 'cancelled');
      continue;
    }
    // An archived session is put away by the person: the archive keeps its record, and
    // a resumed turn would write a plain journal beside the compressed one.
    if (info.archived || session.archivedAt) {
      named(claim, prior, 'cancelled: the session was archived before the run declared its outcome', 'cancelled');
      continue;
    }
    // The work declared before its row landed: the declaration is the verdict, not a turn.
    if (session.outcome) {
      const at = new Date().toISOString();
      record({
        sourceKey: claim.sourceKey,
        dedupeKey: claim.dedupeKey,
        startedAt: at,
        endedAt: at,
        verdict: 'outcome',
        outcomeStatus: session.outcome.status,
        ...(session.outcome.summary ? { summary: session.outcome.summary } : {}),
        deferrals: prior?.deferrals ?? [],
        recovered: true,
        ...(prior?.caughtUp ? { caughtUp: true } : {}),
        ...(prior?.handedBack ? { handedBack: true } : {}),
      });
      continue;
    }

    // The ledger's window is the proof. An open row of the key, or a window reaching back
    // past the claim, attests the run is still open; a claim past that reach is held out
    // by NAME, because the missing row may be a verdict the window rolled out.
    if (!ledgerAttests(claim, keyRows)) {
      const line = `pipelineRecover: the runs ledger cannot attest that dedupeKey ${claim.dedupeKey} (session ${sessionId}) is still open — no row of its own and no window reaching back to the claim; a person decides, never auto-run`;
      heldOut.push(line);
      deps.log(redactSecrets(line));
      continue;
    }

    const resolved = recoveredAgent(claim, session.project ?? info.project ?? null, deps);
    if ('refused' in resolved) {
      heldOut.push(resolved.refused);
      deps.log(resolved.refused);
      continue;
    }

    // Another live process owns the session: it is not ours to take and not a twin, but
    // the sweep says why it left the claim alone.
    if (acquireLock(info.dir, sessionId, deps.registry.lockToken).status === 'held') {
      deps.log(redactSecrets(`pipeline ${claim.dedupeKey}: not a candidate — session ${sessionId} is held by another process`));
      continue;
    }

    let conversation: Conversation;
    try {
      conversation = deps.registry.restore(session, fingerprint, info.dir, { policy: resolved.policy });
    } catch (e) {
      // The sweep took the lock above; a session it cannot open must not read `held` to
      // every other process for the daemon's life.
      releaseLock(info.dir, sessionId, deps.registry.lockToken);
      heldOut.push(`pipelineRecover: the run's session ${sessionId} could not be opened: ${redactSecrets(messageOf(e))}`);
      continue;
    }
    // What the session file does not keep: the model role, the file's block, its rules and
    // the leash. One bad candidate is named and set down; it never stops the sweep.
    try {
      const role = roleStart(deps.config().ai, resolved.agent.model, conversation.providerOf());
      if (role.model) conversation.model = role.model;
      else if (role.note) deps.log(redactSecrets(role.note));
      conversation.task = fillPrompt(resolved.agent, claim.params ?? {});
      conversation.reaction = new ReactionPolicy(resolved.agent.onAsk);
      conversation.setAutoMode(resolved.mode, false);
      closeInterruptedAsk(conversation, journalPath(info.dir, sessionId));
    } catch (e) {
      try { conversation.close('park'); } catch { /* a session that cannot close is still not driven */ }
      try { conversation.releaseLock(); } catch { /* the lock's own failure is nothing to recover */ }
      heldOut.push(`pipelineRecover: the run for dedupeKey ${claim.dedupeKey} (session ${sessionId}) could not be prepared: ${redactSecrets(messageOf(e))}`);
      continue;
    }

    // Record-first: the claim says this run was picked up before the drive can start a
    // turn. A claim that cannot be stamped is not resumed — the durable record and the
    // drive never disagree.
    try { markDedupeRecovered(claim.sourceKey, claim.dedupeKey); }
    catch (e) {
      try { conversation.close('park'); } catch { /* a session that cannot close is still not driven */ }
      try { conversation.releaseLock(); } catch { /* the lock's own failure is nothing to recover */ }
      heldOut.push(`pipelineRecover: the claim for dedupeKey ${claim.dedupeKey} could not be stamped: ${redactSecrets(messageOf(e))}`);
      continue;
    }

    // The project the run resumes in: the one its session recorded, which is `null` for a
    // run launched without a project — the sweep reads `info.project` as the fallback, the
    // same value the listing took from the session's file.
    const project = session.project ?? info.project ?? null;
    const run: RecoveryRun = {
      claim,
      sessionId,
      conversation,
      agent: resolved.agent,
      spec: {
        agentFile: resolved.agent.id,
        ...(project ? { project } : {}),
        dedupeKey: claim.dedupeKey,
        source: sourceOf(claim.sourceKey),
        ...(claim.params ? { params: claim.params } : {}),
        ...(prior?.caughtUp ? { caughtUp: true } : {}),
        ...(claim.pipeline ? { pipeline: claim.pipeline } : {}),
      },
      // The run resumes now: the row's `startedAt` is the resume's stamp, so the ledger's
      // newest-first order never ties it with the crash row it closes; that row keeps the
      // run's original start.
      startedAt: new Date().toISOString(),
      deferrals: prior?.deferrals ?? [],
      handedBack: prior?.handedBack ?? false,
      caughtUp: prior?.caughtUp ?? false,
    };
    try {
      deps.start(run);
    } catch (e) {
      try { conversation.close('park'); } catch { /* a session that cannot close is still not driven */ }
      try { conversation.releaseLock(); } catch { /* the lock's own failure is nothing to recover */ }
      heldOut.push(`pipelineRecover: the run for dedupeKey ${claim.dedupeKey} could not start: ${redactSecrets(messageOf(e))}`);
      continue;
    }
    running.add(sessionId);
    recovered.push(sessionId);
    agents[sessionId] = run.agent.id;
    deps.log(`pipeline ${claim.dedupeKey}: resumed session ${sessionId}`);
  }

  if (heldOut.length) {
    // A refusal names both sides: the runs already resumed (with their sessions) and the
    // ones held out. A hold-out never hides work the sweep did do.
    const prefix = recovered.length
      ? `pipelineRecover: recovered ${recovered.length}: ${redactSecrets(recovered.join(', '))}; `
      : 'pipelineRecover: ';
    return { refused: `${prefix}held out: ${heldOut.join('; ')}` };
  }
  return { ok: true, recovered, ...(recovered.length ? { agents } : {}) };
}
