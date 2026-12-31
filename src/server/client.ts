// The brain client over a daemon's unix socket (`flow-assist serve`, ./daemon.ts): the
// same surface as the in-process client (`./local.ts`), spoken as JSON lines. The read
// side belongs to the daemon: it pushes a snapshot when the list changes and an event
// when a conversation works. A dropped connection is retried with a bounded backoff, and
// every reconnect asks again for what it missed — the read side is stateless, so
// `snapshot()` answers from the last snapshot the daemon sent and `attach()` asks the
// brain for the conversations and the rows a client that was away needs.
//
// The wire itself is `./protocol.ts` (the request/reply/push frames), one JSON line per
// frame: the connection's first frame states the dialect it speaks (`WIRE_V`), a daemon of
// another one refuses it by name and ends the connection, and inside a dialect a verb added
// later is one more `op`.
import fs from 'node:fs';
import { LineSplitter } from '@flow-assist/remote';
import { WIRE_V } from '@flow-assist/wire';
import { inModelShell } from '../config/load.js';
import { AUTO_CYCLE } from '../assistant/auto.js';
import { leakBytes, leakCountsOn, leakRegister } from '../assistant/leak-counts.js';
import { telemetryGauge } from '../assistant/memory-telemetry.js';
import type { AskQuestion, AskState } from '../assistant/ask.js';
import type { SessionRow } from '../assistant/sessions.js';
import type { AgentTrustOutcome, AnswerOutcome, AttachImageOutcome, Attached, BrainClient, BrainEvent, BrainSnapshot, BusyWorkAnswer, CanRun, CdOutcome, CdTarget, ChildrenData, ConnectionState, ContextData, ConvDraw, ConversationInfo, DaemonReport, EngineState, ExportSessionOutcome, ForkOutcome, FoundAgent, InteractiveRecord, JobOutput, JobRow, LoadedOutcome, LoadedList, MaintenanceOutcome, MarkReadOutcome, MemoryData, NewSessionCarry, OpenOutcome, PathCompleteOutcome, PipelineDetailReply, PipelineEntry, PipelineLaunchOutcome, PipelineLaunchSpec, PipelineListReply, PipelineLiveRow, PipelineRecoverOutcome, PipelineRunOptions, PipelineRunResult, PipelineRunsReply, PipelineTriggerOutcome, PipelineTriggerSpec, PluginCallOutcome, PluginListOutcome, PluginListRow, PluginRemoveOutcome, PluginTrustOutcome, ReloadOutcome, RestoreQueueOutcome, RowData, RunRow, ScheduleEntryRow, ScheduleSpec, ScreenItem, ScreenOpenedResult, ShellWorld, SkillLoadOutcome, StartChildOutcome, StartChildSpec, TakeBackAllOwnOutcome, TakeBackOutcome, TriggerRow, WriteOutcome } from './protocol.js';
import { CAN_RUN_REASONS, emptyDraw, NO_ROWS, PIPELINE_RUN_REASONS } from './protocol.js';

// Bun's unix-connect API — the one call this file needs; its full type definitions are
// not part of the typecheck (the same convention as `src/remote/transport-socket.ts`).
declare const Bun: {
  connect(opts: {
    unix: string;
    socket: { data(socket: unknown, data: Uint8Array): void; open(): void; close(): void; error(socket: unknown, error: Error): void; drain(): void };
  }): Promise<{ write(chunk: Uint8Array): number; end(): void; unref?(): void }>;
};

// How long a reconnect waits: the first retry at once, then doubling to the cap. Bounded
// so a daemon that went away is not hammered and one that comes back is noticed quickly.
export const RETRY_MIN_MS = 100;
export const RETRY_MAX_MS = 2_000;
// How long a departed peer's interactive run survives before the daemon releases it. A
// terminal that loses its socket may be a flap, not a death: this ladder retries at
// `RETRY_MIN_MS` and doubles to `RETRY_MAX_MS`, so several capped retries (and the
// scheduler's slack) fit inside this window; a return in it finds the run still on the
// brain to land or abort. Past it the terminal is gone for good, and the run must not
// hold its conversation busy forever.
export const INTERACTIVE_LEAVE_GRACE_MS = 10_000;

// How long a `pluginCall` waits for the plugin's answer before it settles the caller as
// refused: the hook runs in the daemon and may hang, and a caller must not wait on it
// forever. A test's shorter bound is handed to the client itself (`waitMs`, the seam
// `./screen-broker.ts` names the same way).
export const PLUGIN_CALL_MS = 30_000;

// What a connection gives the client, and the callbacks it is handed. The seam a test
// replaces with a scripted connection (`SocketBrainClient`'s second argument).
export interface ClientSocket { write(chunk: Uint8Array): number; end(): void; unref?(): void }
export interface ClientHandlers {
  data(socket: unknown, data: Uint8Array): void;
  open(): void;
  close(): void;
  error(socket: unknown, error: Error): void;
  drain(): void;
}
export type ConnectFn = (opts: { unix: string; socket: ClientHandlers }) => Promise<ClientSocket>;
const bunConnect: ConnectFn = (opts) => Bun.connect(opts);

const emptySnapshot = (): BrainSnapshot => ({ conversations: [] });

// Whether a rebuilt screen says nothing the one it stands for does not: the transcript is
// compared by identity (the `rows` channel moves it exactly when the list is replaced),
// the rest by content — so a push about one conversation leaves every other view's object
// standing. The child rows are part of the screen (the watch draws them), so a child's
// new row replaces the object as a row of the session does.
const sameDraw = (a: ConvDraw, b: ConvDraw): boolean =>
  a.messages === b.messages && a.status === b.status && a.busy === b.busy && a.autoMode === b.autoMode
  && a.continueOffer === b.continueOffer && a.emptyAnswer === b.emptyAnswer && a.version === b.version
  && JSON.stringify([a.activity, a.pendingConfirm, a.pendingQuestion, a.queued, a.ask, a.tree, a.plan, a.promises, a.prompts, a.shellCwd,
    a.shellStart, a.sessionId, a.title, a.project, a.canStop, a.model, a.modelSet, a.effort, a.effortSet, a.summary, a.usage, a.segmentStartedAt, a.images, a.imageBriefs, a.children])
    === JSON.stringify([b.activity, b.pendingConfirm, b.pendingQuestion, b.queued, b.ask, b.tree, b.plan, b.promises, b.prompts, b.shellCwd,
      b.shellStart, b.sessionId, b.title, b.project, b.canStop, b.model, b.modelSet, b.effort, b.effortSet, b.summary, b.usage, b.segmentStartedAt, b.images, b.imageBriefs, b.children]);

// The whole engine state an answer must be: a reply that lacks a field, or carries one of
// the wrong kind, is a malformed `ok` — refused plainly, never handed to a screen with
// holes.
// One job row a reply must carry whole: a malformed list is refused, never handed to the
// work picker with holes (the same rule as `engine`).
const isJobRows = (v: unknown): v is JobRow[] => Array.isArray(v) && v.every((j) => {
  if (!j || typeof j !== 'object') return false;
  const r = j as { id?: unknown; command?: unknown; state?: unknown; running?: unknown; ms?: unknown; lines?: unknown; owner?: unknown };
  return typeof r.id === 'string' && typeof r.command === 'string' && typeof r.state === 'string'
    && typeof r.running === 'boolean' && typeof r.ms === 'number' && typeof r.lines === 'number'
    && (r.owner === undefined || typeof r.owner === 'string');
});

const isShellRow = (r: unknown): boolean => isJobRows([r]);

const isChildrenData = (v: unknown): v is ChildrenData => {
  if (!v || typeof v !== 'object') return false;
  const d = v as { running?: unknown; ended?: unknown; endedShells?: unknown };
  const row = (r: unknown): boolean => !!r && typeof r === 'object'
    && typeof (r as { node?: unknown }).node === 'string'
    && typeof (r as { label?: unknown }).label === 'string'
    && ((r as { kind?: unknown }).kind === 'task' || (r as { kind?: unknown }).kind === 'subagent')
    && typeof (r as { status?: unknown }).status === 'string';
  // An ended row's `ms`/`tokens` are what its end reported: present, they are numbers —
  // never read as 0 for a row that reported none.
  const ended = (r: unknown): boolean => !!r && typeof r === 'object'
    && ((r as { node?: unknown }).node === undefined || typeof (r as { node?: unknown }).node === 'string')
    && typeof (r as { label?: unknown }).label === 'string'
    && ((r as { kind?: unknown }).kind === 'task' || (r as { kind?: unknown }).kind === 'subagent')
    && typeof (r as { outcome?: unknown }).outcome === 'string'
    && ((r as { ms?: unknown }).ms === undefined || typeof (r as { ms?: unknown }).ms === 'number')
    && ((r as { tokens?: unknown }).tokens === undefined || typeof (r as { tokens?: unknown }).tokens === 'number');
  // `endedShells` is optional (a peer that lists none answers none); present, it is a
  // list of whole job rows — unreadable ones are a refusal, never holes at the panel.
  const shells = d.endedShells === undefined || (Array.isArray(d.endedShells) && d.endedShells.every(isShellRow));
  return Array.isArray(d.running) && d.running.every(row) && Array.isArray(d.ended) && d.ended.every(ended) && shells;
};

const isMemoryData = (v: unknown): v is MemoryData => {
  if (!v || typeof v !== 'object') return false;
  const d = v as { global?: unknown; project?: unknown; projectLabel?: unknown };
  const row = (r: unknown): boolean => !!r && typeof r === 'object'
    && ((r as { scope?: unknown }).scope === 'global' || (r as { scope?: unknown }).scope === 'project')
    && typeof (r as { id?: unknown }).id === 'string'
    && typeof (r as { text?: unknown }).text === 'string';
  return Array.isArray(d.global) && d.global.every(row) && Array.isArray(d.project) && d.project.every(row) && typeof d.projectLabel === 'string';
};

// A schedule entry a reply must carry whole: a malformed list is refused, never drawn with
// holes (the same rule as the engine state and the job rows).
const isScheduleRows = (v: unknown): v is ScheduleEntryRow[] => Array.isArray(v) && v.every((row) => {
  if (!row || typeof row !== 'object') return false;
  const r = row as { id?: unknown; pipeline?: unknown; cron?: unknown; at?: unknown; every?: unknown; nextAt?: unknown; spent?: unknown; broken?: unknown; off?: unknown };
  return typeof r.id === 'string' && typeof r.pipeline === 'string'
    && [r.cron, r.at, r.every, r.broken].every((x) => x === undefined || typeof x === 'string')
    && (r.nextAt === undefined || r.nextAt === null || typeof r.nextAt === 'string')
    && (r.spent === undefined || typeof r.spent === 'boolean')
    && (r.off === undefined || r.off === 'file' || r.off === 'you');
});

// A trigger binding a reply must carry whole: a malformed list is refused, never drawn
// with holes (the same rule as the schedule entries and the job rows).
const isTriggerRows = (v: unknown): v is TriggerRow[] => Array.isArray(v) && v.every((row) => {
  if (!row || typeof row !== 'object') return false;
  const r = row as { rule?: unknown; pipelines?: unknown; paused?: unknown; project?: unknown };
  return typeof r.rule === 'string' && Array.isArray(r.pipelines) && r.pipelines.every((n) => typeof n === 'string')
    && typeof r.paused === 'boolean'
    && (r.project === undefined || typeof r.project === 'string');
});

const isEngineState = (v: unknown): v is EngineState => {
  if (!v || typeof v !== 'object') return false;
  const s = v as { plan?: unknown; prompts?: unknown; queue?: unknown; autoMode?: unknown; shellCwd?: unknown };
  const item = (t: unknown): boolean =>
    !!t && typeof t === 'object'
    && typeof (t as { id?: unknown }).id === 'string'
    && typeof (t as { text?: unknown }).text === 'string'
    && typeof (t as { status?: unknown }).status === 'string';
  return Array.isArray(s.plan) && s.plan.every(item)
    && Array.isArray(s.prompts) && s.prompts.every((p) => typeof p === 'string')
    && Array.isArray(s.queue) && s.queue.every((q) => typeof q === 'string')
    && typeof s.autoMode === 'string' && (AUTO_CYCLE as readonly string[]).includes(s.autoMode)
    && typeof s.shellCwd === 'string';
};

// The context reading a reply must carry whole: a reading missing its ratio is not drawn
// as an empty bar (a bar at 0 would read as a context nobody used).
const isContextData = (v: unknown): v is ContextData => {
  if (!v || typeof v !== 'object') return false;
  const d = v as { reading?: unknown; stubbed?: unknown; recalled?: unknown };
  const r = d.reading as { used?: unknown; window?: unknown; ratio?: unknown; measured?: unknown; parts?: unknown } | undefined;
  const part = (p: unknown): boolean => !!p && typeof p === 'object'
    && typeof (p as { label?: unknown }).label === 'string'
    && typeof (p as { tokens?: unknown }).tokens === 'number';
  return !!r && typeof r.used === 'number' && typeof r.window === 'number'
    && typeof r.ratio === 'number' && typeof r.measured === 'boolean'
    && Array.isArray(r.parts) && r.parts.every(part)
    && typeof d.stubbed === 'number' && typeof d.recalled === 'number';
};

// The outcome an answer verb's reply carries: the `outcome` object the daemon writes, else
// the older bare words (`ok`, `stale`, `error`) a wagon-1 daemon answers with. One shape
// reaches every caller however the door answered.
function answerOutcomeOf(got: Record<string, unknown>): AnswerOutcome {
  const outcome = got.outcome as AnswerOutcome | undefined;
  if (outcome && (outcome.ok === 'applied' || outcome.ok === 'stale'
    || (outcome.ok === 'refused' && typeof outcome.error === 'string'))) return outcome;
  if (got.ok === true) return { ok: 'applied' };
  if (got.stale === true) return { ok: 'stale' };
  return { ok: 'refused', error: typeof got.error === 'string' ? got.error : 'the daemon refused the request' };
}

// Whether a daemon answers on `socketPath` right now. A live listener accepts the probe;
// a stale file (or no file at all) refuses it.
export async function daemonAnswers(socketPath: string): Promise<boolean> {
  if (!fs.existsSync(socketPath)) return false;
  try {
    const probe = await Bun.connect({ unix: socketPath, socket: { data() {}, open() {}, close() {}, error() {}, drain() {} } });
    probe.end();
    return true;
  } catch { return false; }
}

// What attaching to the machine's daemon gave: a client that answered its handshake and
// carries the flip's verbs, a daemon this build may not claim (another wire, or one
// without `hello`), or a handshake that never came. The CLI says its one line for a
// refusal and never stops the daemon: it may hold live turns and other clients.
export type AttachOutcome =
  | { kind: 'up'; client: SocketBrainClient }
  | { kind: 'refused'; reason: 'wire' | 'verbs' }
  | { kind: 'failed'; error: string };

export interface AttachOptions {
  // How long the handshake may take before the attach counts as failed.
  timeoutMs?: number;
  // The seam a test drives: a client of its own over the same socket.
  newClient?: (socket: string) => SocketBrainClient;
}

// The TUI's attach: one socket client, its handshake awaited before a screen is built,
// and the flip's own `hello` asked after it. A wagon-1 daemon answers the handshake (the
// wire only grows inside a dialect) but not `hello`; a daemon of another dialect refuses
// the handshake by name. Either is a meeting the CLI must not fix by killing anything.
export async function attachDaemon(socketPath: string, opts: AttachOptions = {}): Promise<AttachOutcome> {
  const client = (opts.newClient ?? ((socket: string) => new SocketBrainClient(socket)))(socketPath);
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const state = await new Promise<'up' | 'refused' | 'timeout'>((resolve) => {
    let done = false;
    let off = (): void => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (next: 'up' | 'refused' | 'timeout'): void => {
      if (done) return;
      done = true;
      off();
      if (timer) clearTimeout(timer);
      resolve(next);
    };
    const seen = (): 'up' | 'refused' | null =>
      client.connection === 'up' ? 'up' : client.connection.startsWith('refused') ? 'refused' : null;
    // The handshake may have been answered between the constructor and this listener:
    // the state is checked first and again after subscribing, so no `up` is missed.
    const now = seen();
    if (now) { finish(now); return; }
    off = client.events((ev) => {
      if (ev.type === 'up') finish('up');
      else if (ev.type === 'refused') finish('refused');
    });
    const late = seen();
    if (late) { finish(late); return; }
    // Not unref'd: a pending attach is work the CLI waits for, and a timer that does not
    // hold the loop lets the process end with nothing printed.
    timer = setTimeout(() => finish('timeout'), timeoutMs);
  });
  if (state === 'refused') { client.closeConnection(); return { kind: 'refused', reason: 'wire' }; }
  if (state === 'timeout') {
    client.closeConnection();
    return { kind: 'failed', error: `the daemon did not answer its handshake — see the serve log beside ${socketPath}` };
  }
  // The flip's own verb: a daemon from before the flip refuses it by name, and the
  // client never claims such a brain as its own.
  const flip = await client.hello();
  if (!flip) { client.closeConnection(); return { kind: 'refused', reason: 'verbs' }; }
  return { kind: 'up', client };
}

// One outbound frame and how much of it the connection took. `n` is the request number a
// reply is matched by (a read's, or the handshake snapshot's).
interface Frame { bytes: Uint8Array; sent: number; handshake: boolean; n?: number }

const frame = (body: Record<string, unknown>, opts: { handshake?: boolean } = {}): Frame => ({
  bytes: Buffer.from(`${JSON.stringify(body)}\n`),
  sent: 0,
  handshake: opts.handshake === true,
  ...(typeof body.n === 'number' ? { n: body.n } : {}),
});

// Whether a reply's word is one of the door's reasons: the lists come from `./protocol.ts`,
// the same ones the unions are derived from, so a reason added there is read here too.
function reasonOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? value as T : null;
}

// The door's run result as the daemon's reply carries it: the session a started run lives
// in, or a refusal's reason and message; anything else is no result at all.
function runResultOf(value: unknown): PipelineRunResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.ok === true) return typeof v.sessionId === 'string' && v.sessionId ? { ok: true, sessionId: v.sessionId } : null;
  if (v.ok !== false || typeof v.message !== 'string') return null;
  const reason = reasonOf(PIPELINE_RUN_REASONS, v.reason);
  return reason === null ? null : { ok: false, reason, message: v.message };
}

// The door's `canRun` word as the daemon's reply carries it: yes, or a refusal's reason
// and message; anything else is no answer at all.
function canRunOf(value: unknown): CanRun | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.ok === true) return { ok: true };
  if (v.ok !== false || typeof v.message !== 'string') return null;
  const reason = reasonOf(CAN_RUN_REASONS, v.reason);
  return reason === null ? null : { ok: false, reason, message: v.message };
}

// What a reply means to the caller that waits for it: `take` reads what the verb's answer
// carried (`attach`'s conversations and rows; the rest answer as accepted), `fail` is the
// daemon's readable refusal — a verb it cannot carry, or a stale answer. A `read` is asked
// again on a reconnect (a read's answer belongs to the brain); anything else goes out ONCE
// (a verb that must never run twice). A reply that dies with the connection never comes, so
// `lost` settles the caller — the at-most-once trade-off: the frame was whole on the wire or
// it was not, and a verb already sent is never repeated. The one exception is `eventSettled`
// (a parked `askConfirm`): its whole frame stays parked on the brain, and the daemon's
// `ask-done` settles it, so a drop must not resolve it as nobody's consent.
interface Pending {
  body: Record<string, unknown>;
  take: (got: Record<string, unknown>) => void;
  fail: (e: Error) => void;
  // The reply was a refusal (`ok: false`): a verb that reports a fate (an answer verb's
  // `stale`) reads the whole reply here instead of the error alone.
  refused?: (got: Record<string, unknown>) => void;
  read?: true;
  // Settled by an event, not by its reply (`askConfirm`): the reply only says the ask
  // parked, and the daemon's `ask-done` settles it — a whole frame already parked survives
  // the connection, so a drop must not resolve it as nobody's consent.
  eventSettled?: true;
  lost?: () => void;
}

// The bound on the `busy` ask (`serve --stop`/`serve --restart`'s guard): how long a
// daemon that answers nothing may hold it before the ask gives up and speaks none.
export const BUSY_ASK_MS = 2_000;

// How many socket clients this process has built: the counted reading's name carries the
// number, so two live clients never share one reading.
let leakClients = 0;
// The same count for the memory telemetry's gauges, which are registered without the
// counted reading's flag.
let gaugedClients = 0;

export class SocketBrainClient implements BrainClient {
  private conn: ClientSocket | null = null;
  // Outbound frames not yet taken by the kernel. `sent` says how much of a frame the
  // connection took: a frame half on the wire cannot be continued by another connection,
  // and no verb can be repeated for it (a verb answers at acceptance, not at an ack) — the
  // hardening for later is an idempotent request id on the wire. A frame that never
  // started waits here and goes out whole on the next connection; a frame already whole on
  // the wire had its caller settled when the connection went — except an `eventSettled`
  // ask, whose parked frame is the brain's and is settled by `ask-done`.
  //
  // A `handshake` frame (the connection's own `subscribe`/`events`/`snapshot`) is not a
  // verb and is not kept across a drop: every connection asks for what the read side
  // needs of its own, ahead of whatever was queued while the client was down.
  private queue: Frame[] = [];
  // The reads whose answers callers wait for, by request number. An `attach` is a READ:
  // its answer belongs to the brain, not to the connection that carried the ask, so every
  // connection asks again for what is still wanted.
  private readonly pending = new Map<number, Pending>();
  // Who waits for each host ask this client parked (`askConfirm`), per conversation, in
  // the order they were parked: the daemon says the settling of each on `ask-done`, and
  // the oldest one for that conversation takes it. The waiter carries the frame's request
  // number, so settling by event drops the pending entry the reply would have deleted.
  private readonly hostAsks = new Map<string, Array<{ resolve: (ok: boolean | null) => void; n: number }>>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private delay = RETRY_MIN_MS;
  private seq = 0;
  // What the ladder knows of the brain. It starts `down`: a socket that has not answered
  // its handshake is not a brain this client may claim. `up` arrives from the daemon's
  // handshake, a broken socket says `down`, and a refusal names the dialect it speaks.
  private state: ConnectionState = 'down';
  // Whether THIS connection's handshake has been answered. The handshake frames carry no
  // request number and the daemon answers them on `n: 0`, the same number a reply to a
  // fire-and-forget verb has: only an answer heard before the greeting may be read as
  // the handshake's, and only a refusal that names a wire is a dialect refusal.
  private greeted = false;
  // Which connection is the live one: a close or an error from a superseded connection
  // says nothing about the one that replaced it.
  private generation = 0;
  private ending = false;
  private snap: BrainSnapshot = emptySnapshot();
  // The daemon's load report, as the last `attach` answer said it: every answer decides
  // for the daemon that sent it — one carrying the report takes it up, one carrying none
  // leaves this client silent.
  private daemon: DaemonReport | undefined;
  // The transcript each conversation carries, as the `rows` pushes and `attach` say it:
  // the cache `draw` reads by identity (a list replaced when the conversation replaces
  // it — or when the brain's answer refills it after a gap). `draws` remembers each screen
  // so a rebuilt one stands for its predecessor when nothing in it moved (`sameDraw`).
  private readonly rowsById = new Map<string, RowData[]>();
  // When a conversation's rows last arrived by push, and the clock those stamps are in:
  // an `attach` answer speaks for the moment it was asked, so rows a push delivered while
  // it was in flight are newer and stand (`applyAttached`).
  private readonly rowsSeq = new Map<string, number>();
  private rowsEpoch = 0;
  // The last screen uploaded for each conversation, with the key it was uploaded under:
  // a render that asks again with the same screen sends nothing, and a brain that went
  // away and came back is handed the last one again (see `setConnection`).
  private readonly screens = new Map<string, { key: string; items: ScreenItem[] }>();
  private readonly draws = new Map<string, ConvDraw>();
  // The refill every connection asks for (below): one at a time, so a flap asks again
  // rather than piling reads up.
  private refreshing = false;
  private readonly readListeners = new Set<() => void>();
  private readonly eventListeners = new Set<(ev: BrainEvent) => void>();
  private readonly splitter = new LineSplitter((line) => this.heard(line));
  private readonly decoder = new TextDecoder();

  constructor(private readonly socketPath: string, private readonly connect: ConnectFn = bunConnect, private readonly waitMs: number = PLUGIN_CALL_MS) {
    if (leakCountsOn()) this.installLeakReading();
    this.installMemoryGauges();
    this.open();
  }

  // The sample's view of this client's mirrors — entry counts only, cheap enough to read
  // at every telemetry sample (src/assistant/memory-telemetry.ts). The counted reading
  // above reports bytes, on demand; these say whether a cache keeps growing at all.
  private installMemoryGauges(): void {
    const name = `brainClient${++gaugedClients}`;
    telemetryGauge(`${name}.conversations`, this, (c) => c.rowsById.size);
    telemetryGauge(`${name}.rows`, this, (c) => {
      let n = 0;
      for (const rows of c.rowsById.values()) n += rows.length;
      return n;
    });
    telemetryGauge(`${name}.draws`, this, (c) => c.draws.size);
    telemetryGauge(`${name}.screens`, this, (c) => c.screens.size);
  }

  // The counted reading of this client's transcript caches (`FLOW_ASSIST_LEAK_COUNTS=1`,
  // src/assistant/leak-counts.ts): per conversation, how many rows and how many JSON
  // bytes `rowsById` keeps, and the same totals for the screen and draw caches. A
  // measurement run asks for it through the inspector; it names nothing a run can reach
  // without the flag.
  private installLeakReading(): void {
    const name = `brainClient${++leakClients}`;
    leakRegister(`${name}.transcript`, () => {
      const per = [...this.rowsById.entries()].map(([id, rows]) => ({ id, rows: rows.length, bytes: leakBytes(rows) }));
      return {
        conversations: per.length,
        rowsTotal: per.reduce((n, c) => n + c.rows, 0),
        rowsBytes: per.reduce((n, c) => n + c.bytes, 0),
        per,
        rowsSeq: this.rowsSeq.size,
        screens: { count: this.screens.size, bytes: leakBytes([...this.screens.values()]) },
        draws: { count: this.draws.size, bytes: leakBytes([...this.draws.values()]) },
      };
    });
  }

  // ── the connection
  get connection(): ConnectionState { return this.state; }

  // The flip's own greeting, asked once by `attachDaemon`: a daemon from before the flip
  // answers an unknown verb by name, and this resolves false rather than pretending the
  // brain carries what the client will ask next. Never a read: the answer belongs to the
  // connection that carried it.
  hello(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'hello' };
      this.pending.set(n, {
        body,
        take: (got) => resolve((got as { flip?: unknown }).flip === 1),
        refused: () => resolve(false),
        fail: () => resolve(false),
        lost: () => resolve(false),
      });
      this.push(body);
    });
  }

  // One half of a plugin calling the other (`PluginCallOutcome`): the verb names the
  // plugin, its call word and the arguments, and the reply carries what the plugin's
  // `call` hook returned (`value`) or why the call did not run (the daemon's own words).
  // A call is an action and goes out once, as `writeOp` does — a drop settles it as lost,
  // not as something to ask again — and one that never answers is given up on in
  // `waitMs`: the hook runs in the daemon and may hang, and the socket is none the worse
  // for it (a reply heard after this settles the caller is for a request no one waits on
  // and is dropped).
  pluginCall(plugin: string, call: string, args?: unknown): Promise<PluginCallOutcome> {
    return new Promise<PluginCallOutcome>((resolve) => {
      const n = ++this.seq;
      const body: Record<string, unknown> = { n, op: 'pluginCall', plugin, call };
      if (args !== undefined) body.args = args;
      const timer = setTimeout(() => {
        this.pending.delete(n);
        resolve({ ok: false, error: 'pluginCall: no answer in time' });
      }, this.waitMs);
      (timer as unknown as { unref?(): void }).unref?.();
      const settled = (outcome: PluginCallOutcome): void => {
        clearTimeout(timer);
        resolve(outcome);
      };
      this.pending.set(n, {
        body,
        take: (got) => settled({ ok: true, value: got.value }),
        refused: (got) => settled({ ok: false, error: typeof got.error === 'string' ? got.error : 'pluginCall: the daemon refused the request' }),
        fail: (e) => settled({ ok: false, error: `pluginCall: ${e.message}` }),
        lost: () => settled({ ok: false, error: 'pluginCall: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  private setConnection(next: ConnectionState, dialect?: string): void {
    if (this.state === next) return;
    this.state = next;
    if (next === 'up') { this.resendScreens(); this.fire({ type: 'up' }); }
    else if (next === 'down') this.fire({ type: 'down' });
    else this.fire({ type: 'refused', dialect: dialect ?? next.slice('refused('.length, -1) });
  }

  // ── the read side
  // The last snapshot the daemon sent — the same object until something drawn in it
  // moves, as `useSyncExternalStore` needs.
  snapshot(): BrainSnapshot { return this.snap; }

  // A snapshot is the brain's whole list of live conversations: a name the previous one
  // held and this one does not is gone — closed, parked, retired — and takes its cached
  // transcript, screen and draw with it, so what returns is the brain's to send again. A
  // name no snapshot ever held keeps its cache: a draw asked before its conversation
  // begins is one stable empty object, never a fresh one per read.
  private takeSnapshot(snap: BrainSnapshot): void {
    const live = new Set<string>();
    for (const c of snap.conversations) {
      live.add(c.id);
      if (c.sessionId) live.add(c.sessionId);
    }
    for (const c of this.snap.conversations) {
      for (const name of [c.id, ...(c.sessionId ? [c.sessionId] : [])]) {
        if (live.has(name)) continue;
        this.rowsById.delete(name);
        this.rowsSeq.delete(name);
        this.screens.delete(name);
        this.draws.delete(name);
      }
    }
    this.snap = snap;
  }

  // What one conversation draws: the rows the stream carried, under the list's read side
  // of the same conversation. The object stands until something in it moves (that is what
  // `sameDraw` reads). What a client that was away missed is refilled by the brain's own
  // answer — every connection re-asks `attach`, and the daemon replays the transcript on
  // the `events` handshake — never by counting on a line pushed while it was there (R21).
  draw(id: string): ConvDraw {
    return this.buildDraw(id);
  }

  private buildDraw(id: string): ConvDraw {
    // A session born in-process answers to its process key until it is first saved and to
    // its session id after; the brain resolves both names as one conversation, so a draw
    // asked by either is that conversation — its rows live under the entry's canonical id.
    const info = this.snap.conversations.find((c) => c.id === id || c.sessionId === id);
    const next: ConvDraw = info
      // The draw reads the list's own `sessionId`/`title` (one source per name) and
      // treats an absent `canStop` — a frame from before it — as "nothing to stop".
      ? { id, ...info.snap, canStop: info.snap.canStop ?? false, ...(info.sessionId ? { sessionId: info.sessionId } : {}), title: info.title, messages: this.rowsById.get(info.id) ?? NO_ROWS, ask: info.ask, tree: info.tree, status: info.status }
      : emptyDraw(id);
    const prev = this.draws.get(id);
    const kept = prev && sameDraw(prev, next) ? prev : next;
    this.draws.set(id, kept);
    return kept;
  }

  subscribe(fn: () => void): () => void {
    this.readListeners.add(fn);
    return () => { this.readListeners.delete(fn); };
  }

  events(fn: (ev: BrainEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => { this.eventListeners.delete(fn); };
  }

  // The daemon's answer, asked again: a read never dropped, so a reconnect carries it to
  // the next connection and the caller gets what the brain holds now, not what was last
  // pushed to this process. The snapshot the client holds moves with it.
  attach(): Promise<Attached> {
    if (this.ending) return Promise.reject(new Error('the daemon client is closed'));
    return new Promise<Attached>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'attach' };
      // The answer is the brain as of this ask: a rows push that lands before the reply
      // does is newer than it and must not be overwritten.
      const since = this.rowsEpoch;
      this.pending.set(n, { body, read: true, take: (got) => resolve(this.applyAttached(got, since)), fail: reject });
      this.push(body);
    });
  }

  // The brain's answer to a read: its conversations and the rows each holds, taken into
  // the caches `draw` serves. The transcript entries are the answer's own lists — a
  // screen's array moves with them exactly when the brain replaces the list it names. A
  // conversation whose rows a push delivered after this ask was sent keeps that push's
  // list: the answer speaks for the moment it was asked, the push for after it. The
  // daemon's load report is taken per answer, exactly as the frame carries it: a frame
  // carrying none (or a malformed `null`) leaves the attachment without one and CLEARS
  // the kept report — the daemon on the wire now reports nothing, and words of a daemon
  // that is gone are never spoken over it.
  private applyAttached(got: Record<string, unknown>, since: number): Attached {
    const attached: Attached = { conversations: (got.conversations as ConversationInfo[]) ?? [], rows: (got.rows as Array<{ id: string; rows: RowData[] }>) ?? [], ...(got.daemon ? { daemon: got.daemon as DaemonReport } : {}) };
    this.daemon = attached.daemon;
    this.takeSnapshot({ conversations: attached.conversations });
    for (const entry of attached.rows) {
      if ((this.rowsSeq.get(entry.id) ?? 0) > since) continue;
      this.rowsById.set(entry.id, entry.rows);
    }
    this.tell();
    return attached;
  }

  // The daemon's own load report, as the last `attach` answer said it. `undefined` is the
  // daemon this client speaks to reporting nothing — never a report kept from another.
  daemonReport(): DaemonReport | undefined { return this.daemon; }

  // ── the write side
  // Fire and turn: the promise answers as the turn is ACCEPTED (never at its end) — true
  // when the daemon took it up; false when it refused (something already running, a daemon
  // that is stopping) or when the reply died with the connection, so nothing says the turn
  // began. Its end arrives as an event.
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean; skill?: { id: string; source: string; path: string; hash: string; framed: string } }): Promise<boolean> {
    // A closed door sends nothing: the typed line goes back to the chat.
    if (this.ending) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const n = ++this.seq;
      // The person's voice, unless this process is one a model's command started.
      const body = { n, op: 'send', id, text, ...(opts ? { opts } : {}), origin: inModelShell() ? 'model-shell' : 'person' };
      this.pending.set(n, {
        body,
        take: (got) => resolve(got.accepted !== false),
        fail: () => resolve(false),
        // Its reply died with the connection: nothing says the daemon took the turn up, so
        // the truthful answer is that nothing was sent — the chat gives the typed line back.
        lost: () => resolve(false),
      });
      this.push(body);
    });
  }

  stop(id: string, key: string): void { this.push({ op: 'stop', id, key }); }
  // The answer verbs: each goes out ONCE and its reply says the ask's fate. An answer
  // frame the connection dies with is never repeated; its caller is told the verb was
  // lost, in the verb's own name, rather than left waiting.
  answerConfirm(id: string, ok: boolean, opts?: { by?: 'person' | 'dismiss'; node?: string; askId?: string }): Promise<AnswerOutcome> {
    return this.answerOp('answerConfirm', { op: 'answerConfirm', id, ok, ...(opts?.by ? { by: opts.by } : {}), ...(opts?.node ? { node: opts.node } : {}), ...(opts?.askId ? { askId: opts.askId } : {}) });
  }
  answerAsk(id: string, text: string, opts?: { askId?: string }): Promise<AnswerOutcome> {
    return this.answerOp('answerAsk', { op: 'answerAsk', id, text, ...(opts?.askId ? { askId: opts.askId } : {}) });
  }
  setQuestion(id: string, state: AskState, opts?: { askId?: string }): Promise<AnswerOutcome> {
    return this.answerOp('setQuestion', { op: 'setQuestion', id, state, ...(opts?.askId ? { askId: opts.askId } : {}) });
  }
  answerQuestion(id: string, state: AskState, opts?: { askId?: string }): Promise<AnswerOutcome> {
    return this.answerOp('answerQuestion', { op: 'answerQuestion', id, state, ...(opts?.askId ? { askId: opts.askId } : {}) });
  }
  stepParentAsk(id: string, state: AskState, opts?: { node?: string; askId?: string }): Promise<AnswerOutcome> {
    return this.answerOp('stepParentAsk', { op: 'stepParentAsk', id, state, ...(opts?.node ? { node: opts.node } : {}), ...(opts?.askId ? { askId: opts.askId } : {}) });
  }
  // The daemon re-reads its settings files: `ai.*` applies live (the brain reads it per
  // request), every changed structural key is named for the person's restart. The reply
  // carries both lists whole or is refused — never a half-read answer.
  reload(): Promise<ReloadOutcome> {
    return new Promise<ReloadOutcome>((resolve) => {
      const n = ++this.seq;
      // The reload is the person's command: a model-run process declares itself, and
      // the daemon refuses it (the model never approves `ai.*` for the person).
      const body = { n, op: 'reload', origin: inModelShell() ? 'model-shell' : 'person' };
      this.pending.set(n, {
        body,
        take: (got) => {
          const applied = (got as { applied?: unknown }).applied;
          const needsRestart = (got as { needsRestart?: unknown }).needsRestart;
          if (!Array.isArray(applied) || !applied.every((k) => typeof k === 'string')
            || !Array.isArray(needsRestart) || !needsRestart.every((k) => typeof k === 'string')) {
            resolve({ refused: 'reload: the daemon answered without the lists' });
            return;
          }
          resolve({ ok: true, applied: applied as string[], needsRestart: needsRestart as string[] });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'reload: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `reload: ${e.message}` }),
        lost: () => resolve({ refused: 'reload: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }
  // What a kill of this daemon would end: the `busy` read, the daemon's own words over its
  // live work (`workInFlight`). `null` is a daemon that cannot say — one from before the
  // verb answers the read with its readable refusal, or one that answers nothing at all —
  // and the caller's own rule (the old-daemon grace) turns that into silence, never a guess.
  busyWork(): Promise<string[] | null> {
    return new Promise<string[] | null>((resolve) => {
      const n = ++this.seq;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // One settlement for every door: the reply's, the connection's, or the bound below.
      const settle = (running: string[] | null): void => {
        if (timer) { clearTimeout(timer); timer = undefined; }
        this.pending.delete(n);
        resolve(running);
      };
      const body = { n, op: 'busy' };
      this.pending.set(n, {
        body,
        take: (got) => {
          const running = (got as Partial<BusyWorkAnswer>).running;
          settle(Array.isArray(running) && running.every((w) => typeof w === 'string') ? running as string[] : null);
        },
        // A daemon from before the verb refuses by name; so does one stopping. Either way
        // this daemon cannot say what a kill would end, and the asker speaks none.
        refused: () => settle(null),
        fail: () => settle(null),
        lost: () => settle(null),
      });
      // The bound gives up at (BUSY_ASK_MS): a daemon that took the connection and answers
      // nothing must not hold `serve --stop`'s guard open forever. Giving up speaks none —
      // the same silence as every door above — never a guess at what a kill would end. Not
      // unref'd: the command waits for this answer, and a timer that does not hold the
      // loop could let it end without one.
      timer = setTimeout(() => settle(null), BUSY_ASK_MS);
      this.push(body);
    });
  }
  // A client read a session's end: the picker's `done` moves to `idle`. The daemon's
  // answer says applied or refused, in its own words.
  markRead(id: string): Promise<MarkReadOutcome> {
    return new Promise<MarkReadOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'markRead', id };
      this.pending.set(n, {
        body,
        take: () => resolve({ ok: true }),
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'markRead: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `markRead: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'markRead: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // A client asks what its conversation may load: the skills and agents the model's own
  // prompt build lists, at the conversation's shell root, each row carrying its standing.
  // The daemon's answer says the list or a refusal, in its own words.
  loadedList(id: string): Promise<LoadedOutcome> {
    return new Promise<LoadedOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'loadedList', id };
      this.pending.set(n, {
        body,
        take: (got) => resolve({ ok: true, list: got.list as LoadedList }),
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'loadedList: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `loadedList: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'loadedList: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // The `/skill` family: the person's command, whole, on the daemon. The reply carries the
  // fate word the daemon answered with — `sent`, `asked` (the y/n went out and the
  // person's answer completes the flow) or `note` (the host's own words for what it did) —
  // or a refusal in its own words. A daemon that answers none of the three is a refusal,
  // never read as a deed done.
  skillLoad(id: string, name: string, text?: string): Promise<SkillLoadOutcome> {
    return this.skillOp('skillLoad', { op: 'skillLoad', id, name, ...(typeof text === 'string' && text ? { text } : {}) });
  }

  skillTrust(id: string, name: string): Promise<SkillLoadOutcome> {
    return this.skillOp('skillTrust', { op: 'skillTrust', id, name });
  }

  private skillOp(verb: string, body: Record<string, unknown>): Promise<SkillLoadOutcome> {
    return new Promise<SkillLoadOutcome>((resolve) => {
      const n = ++this.seq;
      this.pending.set(n, {
        body: { n, ...body },
        take: (got) => {
          if (got.sent === true) { resolve({ ok: true, sent: true }); return; }
          if (got.asked === true) { resolve({ ok: true, asked: true }); return; }
          if (typeof got.note === 'string') { resolve({ ok: true, note: got.note }); return; }
          resolve({ ok: 'refused', error: `${verb}: the daemon said nothing of what it did` });
        },
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : `${verb}: the daemon refused the request` }),
        fail: (e) => resolve({ ok: 'refused', error: `${verb}: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: `${verb}: the request was lost with the connection` }),
      });
      this.push({ n, ...body });
    });
  }

  // The trust record for an agent file, on the daemon like every record: the reply is the
  // deed (`ok: true`) or the host's own refusal. `hash` is the content the person was
  // asked about (or the bytes a start ran) — without it the daemon binds to the object
  // its own eyes saw, and the ask window narrows to the round trip.
  agentTrust(id: string, name: string, hash?: string): Promise<AgentTrustOutcome> {
    return new Promise<AgentTrustOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'agentTrust', id, name, ...(typeof hash === 'string' && hash ? { hash } : {}) };
      this.pending.set(n, {
        body,
        take: () => resolve({ ok: true }),
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'agentTrust: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `agentTrust: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'agentTrust: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // The `/plugins` family over the registry on the daemon: `pluginList` reads the listing
  // the CLI draws; `pluginTrust` is the person's `plugins trust <name>` (`yes` its
  // `--yes`, the second call after the person answered the retarget question the first
  // refusal carried under `confirm`); `pluginRemove` is `plugins remove <name>`. Each
  // reply carries the CLI's own words; a daemon that answers a success with none of the
  // fate words it should is a refusal, never read as a deed done.
  pluginList(): Promise<PluginListOutcome> {
    return new Promise<PluginListOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'pluginList' };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (Array.isArray(got.plugins) && Array.isArray(got.lines)) {
            resolve({ ok: true, plugins: got.plugins as PluginListRow[], lines: got.lines as string[] });
            return;
          }
          resolve({ ok: 'refused', error: 'pluginList: the daemon said nothing of what it did' });
        },
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'pluginList: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `pluginList: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'pluginList: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  pluginTrust(name: string, yes?: boolean): Promise<PluginTrustOutcome> {
    return new Promise<PluginTrustOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'pluginTrust', name, ...(yes === true ? { yes: true } : {}) };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.note === 'string') { resolve({ ok: true, note: got.note }); return; }
          resolve({ ok: 'refused', error: 'pluginTrust: the daemon said nothing of what it did' });
        },
        refused: (got) => {
          const confirm = got.confirm as { was?: unknown; now?: unknown } | undefined;
          resolve({
            ok: 'refused',
            error: typeof got.error === 'string' ? got.error : 'pluginTrust: the daemon refused the request',
            ...(confirm && typeof confirm.was === 'string' && typeof confirm.now === 'string' ? { confirm: { was: confirm.was, now: confirm.now } } : {}),
          });
        },
        fail: (e) => resolve({ ok: 'refused', error: `pluginTrust: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'pluginTrust: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  pluginRemove(name: string): Promise<PluginRemoveOutcome> {
    return new Promise<PluginRemoveOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'pluginRemove', name };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.note === 'string') { resolve({ ok: true, note: got.note }); return; }
          resolve({ ok: 'refused', error: 'pluginRemove: the daemon said nothing of what it did' });
        },
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'pluginRemove: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `pluginRemove: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'pluginRemove: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  answerSeen(id: string, node: string): Promise<WriteOutcome> {
    return this.writeOp('answerSeen', { op: 'answerSeen', id, node });
  }

  // The brain's session housekeeping: the deleting is the daemon's, so a client asks and
  // learns what went. Best effort at a launch — a lost answer says so, never a made-up
  // count.
  maintain(): Promise<MaintenanceOutcome> {
    return new Promise<MaintenanceOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'maintain' };
      this.pending.set(n, {
        body,
        take: (got) => resolve({
          ok: true,
          pruned: typeof got.pruned === 'number' ? got.pruned : 0,
          swept: typeof got.swept === 'number' ? got.swept : 0,
        }),
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'maintain: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `maintain: ${e.message}` }),
        lost: () => resolve({ refused: 'maintain: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // `/export [path]`: the person's command on the daemon — the session's journal read and
  // the document written THERE (0600, `wx`, never over a file that is already there), the
  // reply carrying the host's own note or refusal. A daemon that answers a success without
  // the note is a refusal, never read as a deed done.
  exportSession(id: string, path?: string): Promise<ExportSessionOutcome> {
    return new Promise<ExportSessionOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'exportSession', id, ...(typeof path === 'string' && path ? { path } : {}) };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.note === 'string') { resolve({ ok: true, note: got.note }); return; }
          resolve({ ok: 'refused', error: 'exportSession: the daemon said nothing of what it did' });
        },
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'exportSession: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `exportSession: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'exportSession: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }
  // A pipeline's launch, and the runs ledger it writes. A launch is an action: its reply
  // names the session the run lives in, and a frame that dies with the connection is never
  // repeated — a second launch of the same key would be a twin, the very thing the key
  // stops. A ledger read is a READ: a drop asks the daemon again on the next connection.
  pipelineLaunch(spec: PipelineLaunchSpec): Promise<PipelineLaunchOutcome> {
    return new Promise<PipelineLaunchOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineLaunch', spec };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.sessionId !== 'string' || !got.sessionId) {
            resolve({ refused: 'pipelineLaunch: the daemon answered without a session' });
            return;
          }
          resolve({ ok: true, sessionId: got.sessionId });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'pipelineLaunch: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `pipelineLaunch: ${e.message}` }),
        lost: () => resolve({ refused: 'pipelineLaunch: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // A trigger for a live chain: an action whose reply says where the message landed and
  // the chain's deferral count, or the refusal in the trigger's own words. A frame that
  // dies with the connection is never repeated — a re-sent trigger would double a fact.
  pipelineTrigger(spec: PipelineTriggerSpec): Promise<PipelineTriggerOutcome> {
    return new Promise<PipelineTriggerOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineTrigger', spec };
      this.pending.set(n, {
        body,
        take: (got) => {
          const to = got.deliveredTo;
          if (to !== 'run' && to !== 'queued') {
            resolve({ refused: 'pipelineTrigger: the daemon answered without a delivery' });
            return;
          }
          resolve({ ok: true, deliveredTo: to, deferrals: typeof got.deferrals === 'number' ? got.deferrals : 0 });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'pipelineTrigger: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `pipelineTrigger: ${e.message}` }),
        lost: () => resolve({ refused: 'pipelineTrigger: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  pipelineRuns(sourceKey?: string, pipeline?: string): Promise<PipelineRunsReply> {
    return new Promise<PipelineRunsReply>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineRuns', ...(sourceKey === undefined ? {} : { sourceKey }), ...(pipeline === undefined ? {} : { pipeline }) };
      this.pending.set(n, {
        body,
        read: true,
        // The wire keeps the ledger under `runs`; a daemon that predates the live list
        // simply omits it, and the reply reads as the ledger alone.
        take: (got) => {
          const live = got.live as PipelineLiveRow[] | undefined;
          resolve({ ok: true, rows: (got.runs as RunRow[] | undefined) ?? [], ...(live && live.length ? { live } : {}) });
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // The pipeline definitions the daemon reads: a READ, asked again after a drop. A reply
  // without the three lists is refused, never shown as "no pipelines".
  pipelineList(project?: string): Promise<PipelineListReply> {
    return new Promise<PipelineListReply>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineList', ...(project === undefined ? {} : { project }) };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!Array.isArray(got.rows) || !Array.isArray(got.shadowed) || !Array.isArray(got.errors)) {
            reject(new Error('pipelineList: the daemon answered without the definitions'));
            return;
          }
          resolve({
            ok: true,
            rows: got.rows as PipelineEntry[],
            shadowed: got.shadowed as PipelineListReply['shadowed'],
            errors: got.errors as PipelineListReply['errors'],
          });
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // One pipeline's detail: a READ, asked again after a drop. The daemon's refusal (a name
  // no definition carries) is the reply's own `refused`; a reply without an entry is one.
  pipelineDetail(name: string, project?: string): Promise<PipelineDetailReply> {
    return new Promise<PipelineDetailReply>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineDetail', name, ...(project === undefined ? {} : { project }) };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!got.entry || typeof got.entry !== 'object' || Array.isArray(got.entry)) {
            resolve({ refused: 'pipelineDetail: the daemon answered without the pipeline' });
            return;
          }
          resolve({
            ok: true,
            entry: got.entry as PipelineEntry,
            ...(got.agent && typeof got.agent === 'object' && !Array.isArray(got.agent) ? { agent: got.agent as FoundAgent } : {}),
            schedules: Array.isArray(got.schedules) ? got.schedules as ScheduleEntryRow[] : [],
            ...(typeof got.scheduleError === 'string' && got.scheduleError ? { scheduleError: got.scheduleError } : {}),
            runs: Array.isArray(got.runs) ? got.runs as RunRow[] : [],
          });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'pipelineDetail: the daemon refused the request' }),
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // The person's own run of a pipeline by name: an ACTION, sent once — a frame lost with
  // the connection is never repeated, and the caller is told the request's fate is
  // unknown, since the run may already have started. The daemon answers the door's whole
  // result, its `reason` included; a request it refused by its shape answers
  // `invalid-args` in the daemon's own words.
  pipelineRun(name: string, args: Record<string, unknown>, opts?: PipelineRunOptions): Promise<PipelineRunResult> {
    return new Promise<PipelineRunResult>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineRun', name, args, ...(opts === undefined ? {} : { opts }) };
      this.pending.set(n, {
        body,
        take: (got) => {
          const result = runResultOf(got.result);
          if (!result) { reject(new Error('pipelineRun: the daemon answered without a result')); return; }
          resolve(result);
        },
        refused: (got) => resolve({ ok: false, reason: 'invalid-args', message: typeof got.error === 'string' ? got.error : 'pipelineRun: the daemon refused the request' }),
        fail: (e) => reject(new Error(`pipelineRun: ${e.message}`)),
        lost: () => reject(new Error('pipelineRun: the request was lost with the connection')),
      });
      this.push(body);
    });
  }

  // Whether the person may run the pipeline now: a READ, asked again after a drop.
  pipelineCanRun(name: string, project?: string): Promise<CanRun> {
    return new Promise<CanRun>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineCanRun', name, ...(project === undefined ? {} : { project }) };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          const can = canRunOf(got.can);
          if (!can) { reject(new Error('pipelineCanRun: the daemon answered without the door\'s word')); return; }
          resolve(can);
        },
        // A request the daemon refused by its shape names no pipeline at all.
        refused: (got) => resolve({ ok: false, reason: 'not-found', message: typeof got.error === 'string' ? got.error : 'pipelineCanRun: the daemon refused the request' }),
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // A pipeline's own lever is an action, like a schedule's pause: it goes out once and
  // answers the write family's fate — applied, or refused in the brain's own words (a
  // name no definition carries, a list the settings file would not take).
  pipelineEnable(name: string, project?: string): Promise<WriteOutcome> {
    return this.writeOp('pipelineEnable', { op: 'pipelineEnable', name, ...(project === undefined ? {} : { project }) });
  }

  pipelineDisable(name: string, project?: string): Promise<WriteOutcome> {
    return this.writeOp('pipelineDisable', { op: 'pipelineDisable', name, ...(project === undefined ? {} : { project }) });
  }

  // A definition removed from the person's own files: an action like the levers, answered
  // with the write family's fate (a refusal in the brain's own words, the file to edit
  // among them).
  pipelineRemove(name: string, project?: string): Promise<WriteOutcome> {
    return this.writeOp('pipelineRemove', { op: 'pipelineRemove', name, ...(project === undefined ? {} : { project }) });
  }

  // A new person-level definition: an action, answered with the write family's fate (a
  // name a file already carries refused with that file).
  pipelineNew(name: string, project?: string): Promise<WriteOutcome> {
    return this.writeOp('pipelineNew', { op: 'pipelineNew', name, ...(project === undefined ? {} : { project }) });
  }

  // The pickup sweep: an action — the daemon resumes the open runs and names the sessions.
  // A frame that dies with the connection is never repeated: a second sweep after a
  // reconnect finds the resumed runs live and leaves them alone.
  pipelineRecover(): Promise<PipelineRecoverOutcome> {
    return new Promise<PipelineRecoverOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'pipelineRecover' };
      this.pending.set(n, {
        body,
        take: (got) => resolve({ ok: true, recovered: Array.isArray(got.recovered) ? got.recovered as string[] : [] }),
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'pipelineRecover: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `pipelineRecover: ${e.message}` }),
        lost: () => resolve({ refused: 'pipelineRecover: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // A schedule entry's add is an action: its reply names the id, and a frame that dies with
  // the connection is never repeated (a second add is another entry, not the one asked
  // for). The refusal is the brain's own words — a bad kind, pipeline, argument or trust
  // record.
  scheduleAdd(spec: ScheduleSpec): Promise<{ ok: true; id: string } | { refused: string }> {
    return new Promise<{ ok: true; id: string } | { refused: string }>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'scheduleAdd', spec };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.id !== 'string' || !got.id) {
            resolve({ refused: 'scheduleAdd: the daemon answered without an id' });
            return;
          }
          resolve({ ok: true, id: got.id });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'scheduleAdd: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `scheduleAdd: ${e.message}` }),
        lost: () => resolve({ refused: 'scheduleAdd: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  scheduleRemove(id: string): Promise<WriteOutcome> {
    return this.writeOp('scheduleRemove', { op: 'scheduleRemove', id });
  }

  schedulePause(id: string): Promise<WriteOutcome> {
    return this.writeOp('schedulePause', { op: 'schedulePause', id });
  }

  scheduleResume(id: string): Promise<WriteOutcome> {
    return this.writeOp('scheduleResume', { op: 'scheduleResume', id });
  }

  // The entries are a READ: a drop asks the daemon again, and the answer is what the file
  // and the state hold then. A reply without whole rows is refused, never shown as "no
  // schedules".
  scheduleList(): Promise<ScheduleEntryRow[]> {
    return new Promise<ScheduleEntryRow[]>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'scheduleList' };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!isScheduleRows(got.schedules)) {
            reject(new Error('scheduleList: the daemon answered without the schedules'));
            return;
          }
          resolve(got.schedules);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // A binding's pause is an action, like a schedule's: it goes out once and answers the
  // write family's fate — applied, or refused in the brain's own words (a rule name it
  // cannot take).
  triggersPause(rule: string): Promise<WriteOutcome> {
    return this.writeOp('triggersPause', { op: 'triggersPause', rule });
  }

  triggersResume(rule: string): Promise<WriteOutcome> {
    return this.writeOp('triggersResume', { op: 'triggersResume', rule });
  }

  // A binding removed from the person's config: an action, answered with the write
  // family's fate.
  triggersRemove(rule: string): Promise<WriteOutcome> {
    return this.writeOp('triggersRemove', { op: 'triggersRemove', rule });
  }

  // The person's bindings are a READ: a drop asks the daemon again, and the answer is
  // what their config holds then. A reply without whole rows is refused, never shown as
  // "no bindings".
  triggersList(): Promise<TriggerRow[]> {
    return new Promise<TriggerRow[]>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'triggersList' };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!isTriggerRows(got.triggers)) {
            reject(new Error('triggersList: the daemon answered without the triggers'));
            return;
          }
          resolve(got.triggers);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // The brain's session list is a READ: a drop asks the daemon again on the next
  // connection, and the answer is whatever the brain holds then.
  sessions(): Promise<SessionRow[]> {
    return new Promise<SessionRow[]>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'sessions' };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => resolve((got.sessions as SessionRow[] | undefined) ?? []),
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // The picker's writes are actions: each goes out once, and its answer is the write
  // family's fate — applied, or refused with the brain's own words (a session another
  // live process holds, a file gone). A frame lost with the connection is never repeated;
  // its `refused` says so, and the client's `connection` says the brain is gone.
  rename(id: string, title: string): Promise<WriteOutcome> {
    return this.writeOp('rename', { op: 'rename', id, title });
  }

  moveToProject(id: string, project: string | null): Promise<WriteOutcome> {
    return this.writeOp('moveToProject', { op: 'moveToProject', id, project });
  }

  remove(id: string): Promise<WriteOutcome> {
    return this.writeOp('remove', { op: 'remove', id });
  }

  archive(id: string): Promise<WriteOutcome> {
    return this.writeOp('archive', { op: 'archive', id });
  }

  unarchive(id: string): Promise<WriteOutcome> {
    return this.writeOp('unarchive', { op: 'unarchive', id });
  }

  // A fresh session is an ACTION, never a read: a frame that dies with the connection is
  // refused, never sent again (a second session is not the one the person asked for). The
  // id is the brain's answer; a reply without one is a malformed answer, refused plainly.
  newSession(carry?: NewSessionCarry): Promise<{ id: string }> {
    return new Promise<{ id: string }>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'newSession', ...(carry === undefined ? {} : { carry }) };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.id !== 'string' || !got.id) {
            reject(new Error('newSession: the daemon answered without an id'));
            return;
          }
          resolve({ id: got.id });
        },
        fail: reject,
        lost: () => reject(new Error('newSession: the request was lost with the connection')),
      });
      this.push(body);
    });
  }

  // The session's end and its write go out once, like every other write on this door: a
  // frame that dies with the connection is refused in the verb's name, never repeated.
  close(id: string, kind: 'park' | 'clear'): Promise<WriteOutcome> {
    return this.writeOp('close', { op: 'close', id, kind });
  }

  persist(id: string): Promise<WriteOutcome> {
    return this.writeOp('persist', { op: 'persist', id });
  }

  // Opening a saved session and moving the on-screen pointer are actions: each goes out
  // once, and its answer is the verb's own fate. A session is drawn under its own id, so
  // the reply carries none.
  openSession(id: string): Promise<OpenOutcome> {
    return this.openOp('openSession', { op: 'openSession', id });
  }

  show(id: string, opts?: { end?: boolean }): Promise<OpenOutcome> {
    return this.openOp('show', { op: 'show', id, ...(opts?.end !== undefined ? { end: opts.end } : {}) });
  }

  // One verb whose answer is "it ran" or "it refused", in the brain's own words.
  private openOp(verb: string, body: Record<string, unknown>): Promise<OpenOutcome> {
    return new Promise<OpenOutcome>((resolve) => {
      const n = ++this.seq;
      const frameBody = { n, ...body };
      this.pending.set(n, {
        body: frameBody,
        take: (got) => resolve({
          ok: true,
          ...(got.takenBack === true ? { takenBack: true } : {}),
          // A parked session's draft comes from its file the same way a taken-back one's
          // comes from the conversation; the screen never reads the session store.
          ...(typeof got.draft === 'string' ? { draft: got.draft } : {}),
        }),
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : `${verb}: the daemon refused the request` }),
        fail: (e) => resolve({ refused: `${verb}: ${e.message}` }),
        lost: () => resolve({ refused: `${verb}: the request was lost with the connection` }),
      });
      this.push(frameBody);
    });
  }

  // `/compact`, `/btw`: the brain's own runs, accepted at once; their ends ride the stream.
  compact(id: string): Promise<WriteOutcome> {
    return this.writeOp('compact', { op: 'compact', id });
  }

  btw(id: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('btw', { op: 'btw', id, text });
  }

  // `/cd` is a write whose answer names the directory the brain holds now: the screen
  // never derives one from its own config.
  setCwd(id: string, target: CdTarget): Promise<CdOutcome> {
    return new Promise<CdOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'setCwd', id, target };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.cwd !== 'string') {
            resolve({ refused: 'setCwd: the daemon answered without the directory' });
            return;
          }
          resolve({ ok: true, cwd: got.cwd });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'setCwd: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `setCwd: ${e.message}` }),
        lost: () => resolve({ refused: 'setCwd: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // A path word's completion: the seam the `/cd` and shell-mode completers read a listing
  // of the brain's filesystem through — the word as typed, the reply the completer's
  // candidates and the directory they are relative to. A refusal is the daemon's own
  // words; a reply that carries neither candidates nor cwd is malformed, never read as an
  // empty offer (an empty listing is a reply that carries `[]`).
  completePath(id: string, word: string, dirsOnly?: boolean): Promise<PathCompleteOutcome> {
    return new Promise<PathCompleteOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'completePath', id, word, ...(dirsOnly === true ? { dirsOnly: true } : {}) };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (!Array.isArray(got.candidates) || typeof got.cwd !== 'string') {
            resolve({ ok: 'refused', error: 'completePath: the daemon answered without the candidates' });
            return;
          }
          resolve({ ok: true, candidates: got.candidates as string[], names: (got.names ?? {}) as Record<string, string>, cwd: got.cwd });
        },
        refused: (got) => resolve({ ok: 'refused', error: typeof got.error === 'string' ? got.error : 'completePath: the daemon refused the request' }),
        fail: (e) => resolve({ ok: 'refused', error: `completePath: ${e.message}` }),
        lost: () => resolve({ ok: 'refused', error: 'completePath: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // A child the person starts: an action whose reply names the node a later message and a
  // stop reach it by.
  startChild(id: string, spec: StartChildSpec): Promise<StartChildOutcome> {
    return new Promise<StartChildOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'startChild', id, spec };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.node !== 'string' || !got.node) {
            resolve({ refused: 'startChild: the daemon answered without the child' });
            return;
          }
          resolve({ ok: true, node: got.node });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'startChild: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `startChild: ${e.message}` }),
        lost: () => resolve({ refused: 'startChild: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // The children are a READ: a drop asks the daemon again, and the answer is what the
  // brain holds then. A reply without the running list is refused, never read as "none";
  // a reply that lists no ended shells answers none (`endedShells` is optional).
  children(id: string): Promise<ChildrenData> {
    return new Promise<ChildrenData>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'children', id };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!isChildrenData(got.children)) {
            reject(new Error('children: the daemon answered without the list'));
            return;
          }
          resolve({ ...got.children, endedShells: got.children.endedShells ?? [] });
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  tellChild(id: string, node: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('tellChild', { op: 'tellChild', id, node, text });
  }

  stopChild(id: string, node: string | null): Promise<WriteOutcome> {
    return this.writeOp('stopChild', { op: 'stopChild', id, node });
  }

  closeChild(id: string, node: string): Promise<WriteOutcome> {
    return this.writeOp('closeChild', { op: 'closeChild', id, node });
  }

  // The memory lists are a READ of the files; a drop asks again.
  memory(id: string): Promise<MemoryData> {
    return new Promise<MemoryData>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'memory', id };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!isMemoryData(got.memory)) {
            reject(new Error('memory: the daemon answered without the lists'));
            return;
          }
          resolve(got.memory);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  forgetMemory(id: string, facts: Array<{ scope: 'global' | 'project'; id: string }>): Promise<WriteOutcome> {
    return this.writeOp('forgetMemory', { op: 'forgetMemory', id, facts });
  }

  acceptMemory(id: string, facts: Array<{ scope: 'global' | 'project'; id: string; hash: string }>): Promise<WriteOutcome> {
    return this.writeOp('acceptMemory', { op: 'acceptMemory', id, facts });
  }

  // A note the screen says into the conversation: one action, answered by the brain.
  note(id: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('note', { op: 'note', id, text });
  }

  // The `/usage` body, answered by the brain: read-only. One request, one value. The
  // reply carries the body as the lines a face draws (`lines`) and whole (`value`); this
  // verb answers with the whole, and a reply that carries only the lines still answers —
  // they are one text. Given up on in `waitMs` like every other op whose reply is data.
  usage(id: string, arg: string): Promise<string> {
    return new Promise<string>((resolve) => {
      const n = ++this.seq;
      const body: Record<string, unknown> = { n, op: 'usage', id, arg };
      const timer = setTimeout(() => {
        this.pending.delete(n);
        resolve('usage: no answer in time');
      }, this.waitMs);
      (timer as unknown as { unref?(): void }).unref?.();
      const settled = (text: string): void => {
        clearTimeout(timer);
        resolve(text);
      };
      this.pending.set(n, {
        body,
        take: (got) => settled(
          typeof got.value === 'string' ? got.value
            : Array.isArray(got.lines) ? (got.lines as string[]).join('\n')
              : 'usage: unexpected answer'),
        refused: (got) => settled(typeof got.error === 'string' ? got.error : 'usage: the daemon refused the request'),
        fail: (e) => settled(`usage: ${e.message}`),
        lost: () => settled('usage: the request was lost with the connection'),
      });
      this.push(body);
    });
  }

  pluginNote(id: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('pluginNote', { op: 'pluginNote', id, text });
  }

  setDraft(id: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('setDraft', { op: 'setDraft', id, text });
  }

  retire(id: string): Promise<WriteOutcome> {
    return this.writeOp('retire', { op: 'retire', id });
  }

  // The person attached an image by its path: only the path crosses the wire; the brain
  // reads the file and answers the token number. An action: a lost frame is refused, never
  // retried (the file may have been read once already).
  attachImage(id: string, path: string): Promise<AttachImageOutcome> {
    return new Promise<AttachImageOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'attachImage', id, path };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.image !== 'number') {
            resolve({ refused: 'attachImage: the daemon answered without the token' });
            return;
          }
          resolve({ ok: true, n: got.image });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'attachImage: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `attachImage: ${e.message}` }),
        lost: () => resolve({ refused: 'attachImage: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // A fork is an action whose reply names the row it made. An answer without an id is not
  // the branch anything can be shown by: it is refused, never handed to a screen as an
  // empty one.
  fork(id: string, kind: 'fork' | 'btw', text?: string): Promise<ForkOutcome> {
    return new Promise<ForkOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'fork', id, kind, ...(text === undefined ? {} : { text }) };
      this.pending.set(n, {
        body,
        take: (got) => {
          if (typeof got.id !== 'string' || !got.id) {
            resolve({ refused: 'fork: the daemon answered without the branch' });
            return;
          }
          resolve({ ok: true, id: got.id });
        },
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'fork: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `fork: ${e.message}` }),
        lost: () => resolve({ refused: 'fork: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  enqueue(id: string, text: string): void {
    this.push({ op: 'enqueue', id, text, origin: inModelShell() ? 'model-shell' : 'person' });
  }

  // What the person sees now: uploaded as one fire-and-forget line, only when the items
  // move (the key is their JSON), and again on a reconnect — a brain that went away has
  // no screen. Last write wins on the brain; nothing waits for an answer.
  setScreen(id: string, items: ScreenItem[]): void {
    if (!id) return;
    const key = JSON.stringify(items);
    if (this.screens.get(id)?.key === key) return;
    this.screens.set(id, { key, items });
    this.push({ op: 'setScreen', id, items });
  }

  // What this client did with an `openScreen` request, in its own words. The reply is a
  // verb (at most once): a lost frame is refused, never repeated — the waiting `ui_open`
  // then reads the brain's own timeout refusal, not a second attempt.
  screenOpened(id: string, request: string, result: ScreenOpenedResult): Promise<WriteOutcome> {
    return this.writeOp('screenOpened', { op: 'screenOpened', id, request, result });
  }

  // Every screen this client last uploaded, to a connection that has just answered its
  // handshake: the brain may be a new one, and the screen is what makes a request honest.
  private resendScreens(): void {
    for (const [id, screen] of this.screens) this.push({ op: 'setScreen', id, items: screen.items });
  }

  // The engine state is a READ: a drop asks the daemon again on the next connection, and
  // the answer is what the brain holds then — the plan, the history, the queue's texts,
  // the auto mode and the shell's directory.
  engine(id: string): Promise<EngineState> {
    return new Promise<EngineState>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'engine', id };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          // A malformed `ok` never reaches the screen: the read it asked for is refused
          // in the verb's own name, and the last pushed state stands.
          if (!isEngineState(got.engine)) {
            reject(new Error('engine: the daemon answered without the state'));
            return;
          }
          resolve(got.engine);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // `/context` is a READ of the brain's own reading — its screens, plan, summary and
  // history make it — so a drop asks it again and the answer is what the brain holds then.
  // A reply that lacks the reading is refused whole, never drawn with holes.
  context(id: string): Promise<ContextData> {
    return new Promise<ContextData>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'context', id };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!isContextData(got.context)) {
            reject(new Error('context: the daemon answered without the reading'));
            return;
          }
          resolve(got.context);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // The person's shell runs on the brain: `!command` and `!cmd &` are one action, sent
  // once — a frame lost with the connection is refused in the verb's name, never
  // repeated (a command already on the wire is not started twice).
  shell(id: string, cmd: string, opts?: { background?: boolean }): Promise<WriteOutcome> {
    return this.writeOp('shell', { op: 'shell', id, cmd, ...(opts?.background ? { background: true } : {}) });
  }

  // The background shells of the conversation's subtree are a READ: a drop asks the
  // daemon again on the next connection, and the answer is what the brain holds then. A
  // reply without the list, or with a row missing a field, is refused — never read as
  // "no jobs", which would hide a running shell from the work picker.
  jobs(id: string): Promise<JobRow[]> {
    return new Promise<JobRow[]>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'jobs', id };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          if (!isJobRows(got.jobs)) {
            reject(new Error('jobs: the daemon answered without the list'));
            return;
          }
          resolve(got.jobs);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // One background shell's output is a READ: the pager may poll it while the job
  // prints, and a reconnect asks the brain again. An answer without the console data is
  // refused rather than drawn as an empty pager.
  jobOutput(id: string, name: string): Promise<JobOutput> {
    return new Promise<JobOutput>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'jobOutput', id, name };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          const out = got.jobOutput as JobOutput | undefined;
          if (!out || typeof out !== 'object' || !out.data || typeof out.data.text !== 'string' || typeof out.startedAt !== 'number') {
            reject(new Error('jobOutput: the daemon answered without the output'));
            return;
          }
          resolve(out);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // A job the person ends goes out once, like every other write on this door.
  killJob(id: string, name: string): Promise<WriteOutcome> {
    return this.writeOp('killJob', { op: 'killJob', id, name });
  }

  // The world a terminal's `!!` runs in is a READ: the brain's answer belongs to the
  // brain, so a reconnect asks it again rather than leaving the caller waiting.
  shellEnv(id: string): Promise<ShellWorld> {
    return new Promise<ShellWorld>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'shellEnv', id };
      this.pending.set(n, {
        body,
        read: true,
        take: (got) => {
          const world = got.shellEnv as ShellWorld | undefined;
          if (!world || typeof world.cwd !== 'string' || !world.env || typeof world.env !== 'object') {
            reject(new Error('shellEnv: the daemon answered without the world'));
            return;
          }
          resolve(world);
        },
        fail: reject,
        lost: () => { /* a read is asked again on the next connection */ },
      });
      this.push(body);
    });
  }

  // The terminal's `!!` begins as an action: the brain holds the conversation busy until
  // the recording lands or the abort releases it.
  interactiveStart(id: string, line: string): Promise<WriteOutcome> {
    return this.writeOp('interactiveStart', { op: 'interactiveStart', id, line });
  }

  // The terminal's `!!` recording is an ACTION, at most once: it lands once, and a frame
  // lost with the connection is refused, never re-sent (one run's recording is never
  // landed twice). The terminal deletes its temp recording on return, so a drop during
  // the upload discards the person's recorded run; the TUI restores the typed command
  // and calls `interactiveAbort` — no idempotent run id is grown for this.
  recordInteractive(id: string, record: InteractiveRecord): Promise<WriteOutcome> {
    return this.writeOp('recordInteractive', { op: 'recordInteractive', id, record });
  }

  // Letting go is an action too; a lost abort leaves the run to the next `stop`/abort.
  interactiveAbort(id: string, reason: string): Promise<WriteOutcome> {
    return this.writeOp('interactiveAbort', { op: 'interactiveAbort', id, reason });
  }

  // The engine's write verbs go out once and answer the write family's fate, as every
  // other write on this door does: applied, or refused in the brain's own words.
  setAutoMode(id: string, mode: import('../assistant/auto.js').AutoMode): Promise<WriteOutcome> {
    return this.writeOp('setAutoMode', { op: 'setAutoMode', id, mode });
  }

  // `/model` and `/effort` are writes to the session's own state: each goes out once and
  // answers the write family's fate; `null` names the config's model, and the model's own
  // effort, as the bare commands' reset rows do.
  setModel(id: string, model: string | null): Promise<WriteOutcome> {
    return this.writeOp('setModel', { op: 'setModel', id, model });
  }

  setEffort(id: string, effort: string | null): Promise<WriteOutcome> {
    return this.writeOp('setEffort', { op: 'setEffort', id, effort });
  }

  holdQueue(id: string): Promise<WriteOutcome> {
    return this.writeOp('holdQueue', { op: 'holdQueue', id });
  }

  releaseQueue(id: string): Promise<WriteOutcome> {
    return this.writeOp('releaseQueue', { op: 'releaseQueue', id });
  }

  pushPrompt(id: string, line: string): Promise<WriteOutcome> {
    return this.writeOp('pushPrompt', { op: 'pushPrompt', id, line });
  }

  // The queue's exits are actions: each removes line(s) from the brain's queue once, and a
  // frame lost with the connection is refused, never repeated (a line taken twice is not a
  // line the person saw). The reply carries the line(s), redacted by the daemon.
  takeBackLast(id: string): Promise<TakeBackOutcome> {
    return new Promise<TakeBackOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'takeBackLast', id };
      this.pending.set(n, {
        body,
        take: (got) => resolve({ ok: true, text: typeof got.text === 'string' ? got.text : null }),
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'takeBackLast: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `takeBackLast: ${e.message}` }),
        lost: () => resolve({ refused: 'takeBackLast: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // ↑'s other exit: EVERY own queued line back at once, in order; `texts: null` is a
  // queue with nothing own queued. The reply carries the lines, redacted by the daemon.
  takeBackAllOwn(id: string): Promise<TakeBackAllOwnOutcome> {
    return new Promise<TakeBackAllOwnOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'takeBackAllOwn', id };
      this.pending.set(n, {
        body,
        take: (got) => resolve({ ok: true, texts: Array.isArray(got.ownTexts) ? (got.ownTexts as unknown[]).map((t) => (typeof t === 'string' ? t : '')) : null }),
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'takeBackAllOwn: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `takeBackAllOwn: ${e.message}` }),
        lost: () => resolve({ refused: 'takeBackAllOwn: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  restoreQueue(id: string): Promise<RestoreQueueOutcome> {
    return new Promise<RestoreQueueOutcome>((resolve) => {
      const n = ++this.seq;
      const body = { n, op: 'restoreQueue', id };
      this.pending.set(n, {
        body,
        take: (got) => resolve({ ok: true, texts: Array.isArray(got.texts) ? got.texts as string[] : [] }),
        refused: (got) => resolve({ refused: typeof got.error === 'string' ? got.error : 'restoreQueue: the daemon refused the request' }),
        fail: (e) => resolve({ refused: `restoreQueue: ${e.message}` }),
        lost: () => resolve({ refused: 'restoreQueue: the request was lost with the connection' }),
      });
      this.push(body);
    });
  }

  // The person's own words into a living session. The origin is what THIS process can
  // establish about itself, read from the same marker the model's commands carry
  // (`FLOW_ASSIST_MODEL_SHELL=1`, src/config/load.ts): such a process says so on the wire
  // and the daemon refuses it. A voice that is not the person's never becomes the person's
  // words here; `post` frames outside data as data.
  resume(id: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('resume', { op: 'resume', id, text, origin: inModelShell() ? 'model-shell' : 'person' });
  }

  // Outside data into a living session: the inbox's framing, never the person's words.
  post(id: string, text: string): Promise<WriteOutcome> {
    return this.writeOp('post', { op: 'post', id, text, origin: inModelShell() ? 'model-shell' : 'plugin' });
  }

  // One write verb's frame and its answer: taken up, or refused with the daemon's words.
  // The frame is an action, never a read — a drop settles it as lost, not as something to
  // ask again (a verb already on the wire is never repeated). A close of a failed child
  // carries its last words in the reply (`said`); the other verbs answer the bare `ok`.
  private writeOp(verb: string, body: Record<string, unknown>): Promise<WriteOutcome> {
    const refusal = (got: Record<string, unknown>): WriteOutcome => ({
      refused: typeof got.error === 'string' ? got.error : `${verb}: the daemon refused the request`,
    });
    return new Promise<WriteOutcome>((resolve) => {
      const n = ++this.seq;
      const frameBody = { n, ...body };
      this.pending.set(n, {
        body: frameBody,
        take: (got) => resolve(typeof got.said === 'string' ? { ok: true, said: got.said } : { ok: true }),
        refused: (got) => resolve(refusal(got)),
        fail: (e) => resolve({ refused: `${verb}: ${e.message}` }),
        lost: () => resolve({ refused: `${verb}: the request was lost with the connection` }),
      });
      this.push(frameBody);
    });
  }

  // One answer verb's frame and the fate its reply carries: `applied`, `stale` or
  // `refused` with the daemon's words. The frame is an action, never a read — a drop
  // settles it as `lost`, not as something to ask again: the brain may have applied the
  // answer with only its reply dead, so nothing is claimed on its behalf.
  private answerOp(verb: string, body: Record<string, unknown>): Promise<AnswerOutcome> {
    return new Promise<AnswerOutcome>((resolve) => {
      const n = ++this.seq;
      const frameBody = { n, ...body };
      this.pending.set(n, {
        body: frameBody,
        take: (got) => resolve(answerOutcomeOf(got)),
        refused: (got) => resolve(answerOutcomeOf(got)),
        fail: (e) => resolve({ ok: 'refused', error: `${verb}: ${e.message}` }),
        lost: () => resolve({ ok: 'lost' }),
      });
      this.push(frameBody);
    });
  }

  // A y/n the chat's own flows open on a conversation. The ask is parked on the daemon;
  // whatever settles it — this client's key or another's — arrives as `ask-done` and
  // settles the oldest waiter here. A refusal (the daemon stopping, a malformed ask)
  // says why and never parks anything.
  askConfirm(id: string, request: { title: string; line: string; hint: string }, name: 'agent' | 'skill' = 'agent'): Promise<boolean | null> {
    // A closed door has nothing to park on: nobody can consent, and the flow is told so
    // rather than left waiting on a promise this client will never settle.
    if (this.ending) return Promise.resolve(null);
    return new Promise<boolean | null>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'askConfirm', id, request, name };
      const queue = this.hostAsks.get(id) ?? [];
      queue.push({ resolve, n });
      this.hostAsks.set(id, queue);
      this.pending.set(n, {
        body,
        eventSettled: true,
        take: () => { /* parked: the ask-done event settles this one */ },
        fail: (e) => {
          const q = this.hostAsks.get(id);
          const at = q ? q.findIndex((w) => w.resolve === resolve) : -1;
          if (at >= 0) q!.splice(at, 1);
          reject(e);
        },
        // The ask goes out once (a re-send would park it twice); a frame lost with a dying
        // connection was never answered for — the flow it held is told nobody consented.
        lost: () => {
          const q = this.hostAsks.get(id);
          const at = q ? q.findIndex((w) => w.resolve === resolve) : -1;
          if (at >= 0) q!.splice(at, 1);
          resolve(null);
        },
      });
      this.push(body);
    });
  }

  // The chat's own question wizard: the request parks the ask on the daemon and answers
  // when whoever holds it settles it. The reply carries the settled state.
  askUser(id: string, questions: AskQuestion[]): Promise<AskState> {
    // A closed door cannot park a question: the caller is told the client is gone rather
    // than waiting on a reply that will never come.
    if (this.ending) return Promise.reject(new Error('the daemon client is closed'));
    return new Promise<AskState>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'askUser', id, questions };
      this.pending.set(n, {
        body,
        take: (got) => resolve(got.state as AskState),
        fail: reject,
        lost: () => reject(new Error('askUser: the request was lost with the connection')),
      });
      this.push(body);
    });
  }

  // Ends the connection for good — a TUI closing, a test finishing. The interface has no
  // such verb (a client disappears the way a process does); this one lets a caller be
  // tidy about it. The verb `close(id, kind)` is the session's end and is a different
  // thing: this method only drops the socket.
  closeConnection(): void {
    this.ending = true;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    this.queue.length = 0;
    // A read still waiting has no daemon to answer it: say so instead of leaving the
    // caller's promise waiting on a connection this client will not open again.
    for (const [, waiting] of this.pending) waiting.fail(new Error('the daemon client is closed'));
    this.pending.clear();
    for (const [, queue] of this.hostAsks) for (const waiter of queue.splice(0)) waiter.resolve(null);
    this.hostAsks.clear();
    const conn = this.conn;
    this.conn = null;
    conn?.end();
  }

  // ── the connection
  private open(): void {
    if (this.ending) return;
    const gen = ++this.generation;
    this.connect({ unix: this.socketPath, socket: {
      open: () => {},
      data: (_s, d) => { if (gen === this.generation) this.splitter.feed(this.decoder.decode(d, { stream: true })); },
      drain: () => this.flush(),
      close: () => this.dropped(gen),
      error: () => this.dropped(gen),
    } }).then((conn) => {
      if (this.ending || gen !== this.generation) { conn.end(); return; }
      conn.unref?.();
      this.conn = conn;
      this.greeted = false;
      this.delay = RETRY_MIN_MS;
      // The subscription is the connection's own: the daemon pushes snapshots and events
      // to it, and re-asks the snapshot first, so a reconnect has what it missed — ahead
      // of whatever was queued while the connection was down. The first frame states the
      // dialect this client speaks; a daemon of another one refuses it by name and ends
      // the connection.
      this.queue.unshift(
        frame({ v: WIRE_V, op: 'subscribe' }, { handshake: true }),
        frame({ op: 'events' }, { handshake: true }),
        frame({ n: ++this.seq, op: 'snapshot' }, { handshake: true }),
      );
      // Every connection re-asks what the view draws: `attach`'s answer is the brain's
      // transcript as of now, so a screen never counts on having caught a pushed line
      // while it was there (R21) nor on the replay the `events` handshake carries — the
      // draw's own channel refills it. One refill at a time: a flap with one still waiting
      // sends that one again (it is a read), never a stack of them.
      if (!this.refreshing) {
        this.refreshing = true;
        const n = ++this.seq;
        const body = { n, op: 'attach' };
        const since = this.rowsEpoch;
        this.pending.set(n, {
          body,
          read: true,
          take: (got) => { this.refreshing = false; this.applyAttached(got, since); },
          // A read is never settled as lost by a drop (`dropped` keeps it), so only `fail`
          // settles it here — the closed door, where no answer will come.
          fail: () => { this.refreshing = false; },
        });
        this.queue.push(frame(body));
      }
      // A read whose answer is still wanted goes out on this connection too, whatever the
      // last one took of it: the answer is the brain's, asked again. An action waits in the
      // queue it was pushed with — sent once — and one already queued is not asked twice.
      const queued = new Set(this.queue.map((f) => f.n));
      for (const [n, waiting] of this.pending) if (waiting.read === true && !queued.has(n)) this.queue.push(frame(waiting.body));
      this.flush();
    }, () => this.dropped(gen));
  }

  // A connection's own word: one a newer connection superseded says nothing.
  private dropped(gen: number): void {
    if (gen !== this.generation) return;
    this.conn = null;
    this.greeted = false;
    // The brain is gone as of this moment: the ladder may bring it back, but until the
    // next handshake says `up` this client does not know that it did.
    if (this.state === 'up') this.setConnection('down');
    // A half-written action is not an action: the next connection carries whole lines
    // only, so the rest of it dies here rather than reaching a daemon as a fragment it
    // would refuse. An action goes out ONCE — whole and shifted off the queue, or cut with
    // this connection — and a reply that dies with it is never coming, so its caller is
    // told (`lost`) rather than left waiting for an answer that cannot arrive. A parked
    // ask is the exception: its whole frame is on the brain and `ask-done` settles it. A
    // frame never begun is kept and goes out whole on the next connection; a read is kept
    // too, its answer belonging to the brain and asked again by `open`.
    for (const f of this.queue) {
      if (f.handshake || f.sent === 0 || f.n === undefined) continue;
      const waiting = this.pending.get(f.n);
      if (waiting && waiting.read !== true) {
        this.pending.delete(f.n);
        waiting.lost?.();
      }
    }
    this.queue = this.queue.filter((f) => !f.handshake && f.sent === 0 && (f.n === undefined || this.pending.get(f.n)?.read !== true));
    // An action whose frame already left the queue — written whole before the connection
    // died — is settled the same way: its reply cannot come, and waiting would hang until
    // `close()`. An event-settled ask is left to its `ask-done`, as above.
    const queued = new Set(this.queue.map((f) => f.n));
    for (const [n, waiting] of this.pending) {
      if (waiting.read === true || waiting.eventSettled === true || queued.has(n)) continue;
      this.pending.delete(n);
      waiting.lost?.();
    }
    if (this.ending) return;
    if (this.retry) return;
    const retry = setTimeout(() => { this.retry = null; this.open(); }, this.delay);
    (retry as unknown as { unref?(): void }).unref?.();
    this.retry = retry;
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  private push(body: Record<string, unknown>, opts: { handshake?: boolean } = {}): void {
    if (this.ending) return;
    this.queue.push(frame(body, opts));
    this.flush();
  }

  private flush(): void {
    while (!this.ending && this.conn && this.queue.length) {
      const head = this.queue[0]!;
      const n = this.conn.write(head.sent > 0 ? head.bytes.subarray(head.sent) : head.bytes);
      head.sent += n;
      if (head.sent >= head.bytes.length) { this.queue.shift(); continue; }
      return;
    }
  }

  // ── what the daemon says
  private heard(line: string): void {
    let got: {
      push?: string; snapshot?: BrainSnapshot; event?: BrainEvent;
      n?: number; ok?: boolean; error?: string; stale?: true; outcome?: AnswerOutcome; conversations?: ConversationInfo[]; rows?: Array<{ id: string; rows: RowData[] }>; state?: AskState; sessions?: SessionRow[]; children?: ChildrenData; memory?: MemoryData; cwd?: string; node?: string; image?: number;
    };
    try { got = JSON.parse(line) as typeof got; } catch { return; }
    if (got.push === 'snapshot' && got.snapshot) { this.takeSnapshot(got.snapshot); this.tell(); return; }
    if (got.push === 'event' && got.event) {
      // The connection's own news: the daemon's handshake says `up`; a state a view
      // already holds is not said twice. Set before the listeners hear it, so a view
      // that reads `connection` while handling the event sees the new state.
      if (got.event.type === 'up') { this.greeted = true; this.setConnection('up'); return; }
      if (got.event.type === 'down') { this.setConnection('down'); return; }
      if (got.event.type === 'refused') { this.greeted = true; this.setConnection(`refused(${got.event.dialect})`, got.event.dialect); return; }
      // The transcript a conversation now carries — the list the screen's rows are,
      // replaced as one whenever the conversation replaces it (`draw` reads it back by
      // identity, so the memo the rows key on sees exactly those moves).
      if (got.event.type === 'rows') {
        this.rowsById.set(got.event.id, got.event.rows);
        this.rowsSeq.set(got.event.id, ++this.rowsEpoch);
        this.tell();
      }
      // A host ask this client parked is settled: the oldest waiter for that conversation
      // takes the outcome (its own flow goes on — a dismissal resolves nobody's consent).
      // The pending entry goes with it: a reply that never came would otherwise stand in
      // the map until `close()`.
      if (got.event.type === 'ask-done') {
        const queue = this.hostAsks.get(got.event.id);
        const waiter = queue?.shift();
        if (waiter) { this.pending.delete(waiter.n); waiter.resolve(got.event.ok ?? null); }
        if (queue && !queue.length) this.hostAsks.delete(got.event.id);
      }
      this.fire(got.event);
      return;
    }
    // The handshake answers on `n: 0`, the frame no request number was given — the same
    // number a reply to `stop`/`enqueue` has, so only an answer heard BEFORE this
    // connection's greeting may be read as the handshake's. A `true` is the daemon
    // taking this client up — the only `up` a client may read. A refusal is a dialect
    // one only when it names a wire (`the daemon speaks wire N`); a daemon stopping or
    // a malformed line is just a handshake that did not take, and the socket's death
    // then says `down` like any other. The connection ends behind either refusal.
    if (!this.greeted && got.n === 0) {
      this.greeted = true;
      if (got.ok === true) { this.setConnection('up'); return; }
      const dialect = /wire\s+(\S+)/.exec(String(got.error ?? ''))?.[1];
      if (dialect) { this.setConnection(`refused(${dialect})`, dialect); return; }
      if (this.state === 'up') this.setConnection('down');
      return;
    }
    // The answer to a request a caller waits for: the daemon answers each `n` once.
    const waiting = got.n !== undefined ? this.pending.get(got.n) : undefined;
    if (waiting) {
      this.pending.delete(got.n!);
      if (got.ok === true) waiting.take(got);
      else if (waiting.refused) waiting.refused(got);
      else waiting.fail(new Error(got.error ?? 'the daemon refused the request'));
      return;
    }
    // The answer to the snapshot request: the read side's first state.
    if (got.ok === true && got.snapshot) { this.takeSnapshot(got.snapshot); this.tell(); }
  }

  private tell(): void {
    for (const fn of [...this.readListeners]) {
      try { fn(); } catch { /* a listener is never fatal */ }
    }
  }

  private fire(ev: BrainEvent): void {
    for (const fn of [...this.eventListeners]) {
      try { fn(ev); } catch { /* a listener is never fatal */ }
    }
  }
}
