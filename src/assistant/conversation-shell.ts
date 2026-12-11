// The person's `!command` and `!!command`, run in a conversation. A function over a
// Conversation, which holds the state; its method calls it, and the chat answers its
// events (AGENTS.md, "The chat — the contracts").
import { batcher, LIVE_REDRAW_MS } from './coalesce.js';
import { capConsoleData, consoleData } from './console-view.js';
import { INTERACTIVE_ASK, runInteractive, type InteractiveDeps } from './interactive.js';
import { outputJournal } from './journal.js';
import { encodeBangLine, pushHistory } from './prompt-history.js';
import { hashOf, itemId, type ShellMeta } from './recall.js';
import { formatShell, nextCwd, runMark, runShell as execShell, shellLimits, shellOutcome, tildePath, type ShellResult } from './shell.js';
import type { ViewRecord } from './views.js';
import { keyGlyph } from '../playback/keys.js';
import { callOf } from './conversation-types.js';
import { redactSecrets } from './secrets.js';
import type { Conversation } from './conversation.js';
import type { InteractiveRecord, WriteOutcome } from '../server/protocol.js';

// ── `!command &` — the person starts a background shell (./shell-job.ts) ──
// The same command, directory and whole environment as `!command`; but the conversation is
// not busy, nothing is waited for, and the field is free at once. The block the job leaves
// is its tree row (ask-children-spec.md (agent tree)); a start the host refuses (the limit, with the
// running jobs listed) is said as the `!` errors are. `line` is what was typed, `command`
// what runs: the line is kept for ↑.
export function runBackgroundShell(c: Conversation, command: string, line: string): boolean {
  const started = startBackgroundShell(c, command, line);
  if ('refused' in started) {
    c.emit({ type: 'notice', text: `!: ${started.refused}`, level: 'error' });
    return false;
  }
  return true;
}

// The job `!cmd &` starts, without the chat's notice: the refusal is the caller's to say
// (a wire verb answers it in its own words), and the field's line is kept for ↑ only once
// the job really runs.
export function startBackgroundShell(c: Conversation, command: string, line: string): { ok: true } | { refused: string } {
  const started = c.startJob({ command, cwd: c.shell.cwd(), by: 'person' });
  if ('refused' in started) return { refused: started.refused };
  pushHistory(c.prompts, encodeBangLine(1, line));
  c.deps.showMessage(`${started.job.id} started in the background · ${command.length > 60 ? `${command.slice(0, 60)}…` : command}`);
  c.deps.notify();
  return { ok: true };
}

// ── `!command` — the person runs a shell command (src/assistant/shell.ts) ──
// The chat is busy exactly as while an answer is written — the same spinner,
// and Esc stops it — but no model turn is spent: the result joins the model's
// history and is read with the person's next message.
// `interactive` is `!!command` (src/assistant/interactive.ts): the program gets
// the terminal, what it printed is recorded, and once it is back the recording
// lands the same way — and a turn starts at once with the host's ask to look at
// it. Refused while anything runs, exactly as `!` is: a program taking the
// terminal under a running turn would put its recording in the middle of that
// turn's history, and hide a y/n the turn may be waiting on.
// The caller has refused a busy conversation and an empty command (the chat's own words).
//
// `prepared` is a `!!` run the TERMINAL made (./interactive.ts: the live TTY is there,
// not here): its recording and how it ended arrive as `landInteractiveRun`'s data, and
// this function gives them the same block, history line, journal and ask an in-process
// run leaves — only the spawn in the middle is skipped.
// A `!!` the terminal is running: `startInteractiveRun` opened it and this is what the
// recording lands with — the run's own clock, directory and abort, so `stop` during the
// window reaches the same run the landing closes.
export interface PreparedShellRun {
  result: ShellResult;
  recorded: boolean;
  abort: AbortController;
  startedAt: number;
  cwd: string;
}

export async function runShell(c: Conversation, cmd: string, interactive = false, prepared?: PreparedShellRun): Promise<void> {
  // A prepared run was begun by `startInteractiveRun`: the brain is already busy, the
  // turn-start went out, the ↑ line is kept, and the abort is the one `stop` reaches.
  // Only the end is left to do.
  if (!prepared) {
    c.busy = true; // closed synchronously, as in a turn
    c.busyKind = interactive ? 'interactive' : 'shell';
    pushHistory(c.prompts, encodeBangLine(interactive ? 2 : 1, cmd));
    c.setEmptyAnswer(false); c.setContinueOffer(false);
    c.setToolCount(0);
    c.setBusyDrawn(true);
    // The mark says how it ran, `!` or `‼`.
    c.setToolLabel(`${runMark(interactive)} ${cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd}`);
    c.turnStartedAt = Date.now();
    // The command is the only thing running, so the segment is the whole of it.
    c.beginSegment();
    // The chat: the history walk ends, the field empties (the command is in its block from
    // here on), the error line goes, the ticker starts, the Esc arm goes.
    c.emit({ type: 'turn-start', kind: c.busyKind, label: c.toolLabel });
  }
  const abort = prepared?.abort ?? new AbortController();
  c.abort = abort;
  // What the keys may stop moves with the abort: the read side is told (see `runTurn`).
  c.noticeStateChange();
  if (!prepared) c.stopKey = '';
  if (prepared) c.turnStartedAt = prepared.startedAt;
  const cwd = prepared?.cwd ?? c.shell.cwd();
  const { timeoutMs, maxChars } = shellLimits(c.deps.config() as { shell?: unknown });
  let stopped = false;
  let failed = false;
  // The person's command gets the same live block as the model's. The message
  // is still role `shell`: it joins c.api and ↑/↓ as it always did. Declared
  // OUTSIDE the try so the catch below can still find the message by `callId`
  // if something throws after it was pushed. A completion that arrives after the
  // chat left this conversation (/clear) touches nothing of it but the journal:
  // `c.closed` is checked before its messages, history or shell directory.
  const startedAt = Date.now();
  const callId = `shell#${startedAt}`;
  const liveRec = (data: unknown, phase: ViewRecord['phase'] = 'live'): ViewRecord => ({ kind: 'console', data, phase, startedAt, callId });
  // Set once an interactive run's recording has joined the model's history: the
  // turn that looks at it starts when this command is done (the `finally`).
  let ask = false;
  // In the journal from the moment it starts — a crash mid-command still leaves
  // what ran; its end, when it comes, goes to the same session.
  const journalId = c.journal({ t: 'shell', command: cmd, cwd: tildePath(cwd), ...(interactive ? { interactive: true } : {}) }, { person: true });
  // Its output, whole, as it arrives — the screen and the model keep only its
  // tail; the journal keeps up to OUTPUT_CAP of it.
  const outJournal = outputJournal((ev) => c.journalTo(journalId, ev));
  // The block redraws once per window, not once per chunk: capping the whole output is
  // the expensive part, and a command printing thousands of lines a second would spend
  // the chat's own time on it. Nothing is lost — the run reads whatever arrived. Its
  // final state is placed by the `done` record below, so a run still pending at the end
  // is cancelled rather than drawn over it.
  const paint = batcher(LIVE_REDRAW_MS, () => {
    c.offerLive(liveRec(capConsoleData({ command: cmd, cwd: tildePath(cwd), text: raw, showCwd: true })));
    // Placed now rather than left to `offerLive`'s own window: two windows in a row
    // would double the wait before a line reaches the screen.
    c.flushLive();
  });
  let raw = '';
  try {
    c.liveSeen.add(callId);
    c.setRows((cur) => [...cur, { role: 'shell', content: '', command: cmd, views: [{ ...liveRec(capConsoleData({ command: cmd, cwd: tildePath(cwd), text: '', showCwd: true, interactive })), turn: c.turn }] }]);
    const onOutput = (chunk: string) => {
      outJournal.push(chunk);
      raw += chunk;
      if (raw.length > maxChars * 2) raw = raw.slice(-maxChars);
      paint.arm();
    };
    // The interactive run holds no AbortController of its own: while it runs the
    // terminal is the program's, and no key reaches the chat (flowtty's TTY
    // backend stops reading its input for the hand-over) — Esc and Ctrl+C are
    // the program's keys.
    let recorded = true;
    let r: ShellResult;
    if (prepared) {
      r = prepared.result;
      recorded = prepared.recorded;
    } else if (interactive) {
      // The in-process `!!`: this branch belongs to direct `Conversation` callers and
      // the assistant's in-process shell tests. The TUI's `!!` arrives with `prepared`
      // after the terminal ran the program and only this landing path is shared.
      const svc = c.deps.services() as { suspend?: <T>(fn: () => T | Promise<T>) => Promise<T>; interactive?: InteractiveDeps };
      const run = await runInteractive(cmd, { cwd, maxChars, suspend: svc.suspend ?? (async (fn) => fn()) }, svc.interactive ?? {});
      r = run.result;
      recorded = run.recorded;
    } else {
      r = await execShell(cmd, { cwd, timeoutMs, maxChars, signal: abort.signal, onOutput });
    }
    stopped = r.stopped;
    if (r.stopped && c.stopKey) r.stoppedBy = c.stopKey;
    // Its end, whatever happened to the conversation meanwhile — it ran there.
    // `output` is what the host holds: the last `shell.maxChars` of it.
    // An interactive run has no stream: its recording is what there is.
    if (interactive) outJournal.push(r.output);
    outJournal.end();
    // Read before the end is written: the end names the output item the message will
    // carry, and the id hashes that message's own copy (`formatShell`'s `forModel`).
    const move = nextCwd(c.deps.config() as Record<string, unknown>, cwd, r.pwd);
    const { display, forModel } = formatShell(cmd, r, cwd, timeoutMs, { after: move.cwd, note: move.note, ...(interactive ? { interactive: { recorded } } : {}) });
    const outId = itemId('out', hashOf(forModel));
    c.journalTo(journalId, { t: 'shell-end', command: cmd, status: shellOutcome(r, timeoutMs), ms: r.ms, outId });
    // Everything from here on is display/model-facing state for THIS
    // conversation — skipped whole once the chat has left it (a /clear
    // mid-command: the command still finishes, and draws nothing).
    if (!c.closed) {
      // `cd` sticks, as in a terminal — within the roots.
      if (move.cwd !== cwd) c.shell.setCwd(move.cwd);
      c.flushLive();
      // The block says where a `cd` inside the command left the directory — or
      // that one tried to leave the roots and stayed — the same facts the old
      // markdown line carried, now on the live view instead.
      const data = consoleData(cmd, r, cwd, timeoutMs, true, { movedTo: tildePath(move.cwd), note: move.note, interactive });
      c.setRows((cur) => {
        const next = cur.slice();
        const at = next.findLastIndex((m) => callOf(m) === callId);
        const done = { role: 'shell', content: display, command: cmd, views: [{ ...liveRec(data, 'done'), turn: c.turn }] };
        if (at >= 0) next[at] = done; else next.push(done);
        return next;
      });
      // An interactive run reaches the model only with something to look at: no
      // `script` to record with, or nothing left once the full-screen program's
      // own screen is dropped (vim, less, top), and it is only a block on screen —
      // a turn spent on "(no output)" would cost a request for nothing.
      const seen = !interactive || (recorded && !!r.output.trim());
      // Beside the text, what its stub says once a batch stubs it (src/assistant/
      // recall.ts): the command, how it ended, how long, how many lines.
      const printed = r.output.replace(/\n+$/, '');
      const meta: ShellMeta = { command: cmd, outcome: shellOutcome(r, timeoutMs), ms: r.ms, lines: printed ? printed.split('\n').length : 0, ...(interactive ? { interactive: true } : {}) };
      if (seen) c.api = [...c.api, { role: 'shell', content: forModel, shell: meta }];
      if (interactive && !r.error && !seen) {
        const why = recorded
          ? 'Nothing was printed outside the full-screen program — the assistant was not asked.'
          : 'No usable `script` on PATH — the program ran with the terminal, but nothing was recorded, so the assistant was not asked.';
        c.pushNote(why);
      }
      ask = interactive && seen;
    }
    c.deps.pushLog(`[shell] ${interactive ? '!! ' : ''}${cmd.slice(0, 60)} → ${r.error ? `error: ${r.error}` : r.stopped ? 'stopped' : r.timedOut ? 'timed out' : r.signal ? `killed by ${r.signal}` : `exit ${r.code}`}`);
  } catch (e) {
    stopped = true; // a command that could not run keeps the queue, as a failed turn does
    failed = true;
    c.emit({ type: 'notice', text: `!: ${(e as Error).message}`, level: 'error' });
    outJournal.end();
    c.journalTo(journalId, { t: 'shell-end', command: cmd, status: `could not run: ${(e as Error).message}`, ms: Date.now() - startedAt });
    // The block stops ticking rather than waiting forever for a completion
    // that is never coming — marked failed in place, keeping whatever it had
    // already shown (the way a tool's own thrown view does, agent.ts).
    if (!c.closed) {
      // A live record a finished redraw already left waiting would be placed over the
      // failed block by the flush below: the end wins, not the last picture of the stream.
      c.liveBuf.delete(callId);
      c.setRows((cur) => {
        const next = cur.slice();
        const at = next.findLastIndex((m) => callOf(m) === callId);
        if (at < 0) return cur;
        const target = next[at]!;
        const views = (target.views as ViewRecord[] | undefined) ?? [];
        if (!views.length) return cur;
        next[at] = { ...target, views: [{ ...views[0]!, phase: 'failed', turn: c.turn }] };
        return next;
      });
    }
  } finally {
    // The person's stop marks a run stopped even where the abort never reached it: the
    // `!` shell dies on it, while the interactive run holds the terminal and goes on,
    // and its return after the stop is the run's end (`canStop`'s run that goes on
    // after its abort).
    stopped ||= abort.signal.aborted;
    // An interactive run that was recorded goes on into the turn that looks at
    // it. The chat stays BUSY until that turn has started (the `send` waits one
    // tick, for the render that carries the command's block): a message typed
    // in between queues behind the ask, as behind any turn — never ahead of it.
    // The ask reads a completed run's recording; a stopped or failed end reaches
    // the boundary below instead.
    const askNow = ask && !c.closed && !failed && !stopped;
    c.busy = askNow;
    // A redraw still waiting would draw the block's live state over the finished one.
    paint.cancel();
    if (!c.closed) c.flushLive();
    c.persist();
    if (!askNow) c.setBusyDrawn(false);
    // A command of the person's may have changed a settings file (the guard).
    void c.askConfigChanges();
    c.setToolLabel('');
    c.abort = null;
    c.lastEnd = {
      kind: interactive ? 'interactive' : 'shell',
      outcome: failed ? 'failed' : stopped ? 'stopped' : 'done',
      ms: Date.now() - c.turnStartedAt,
      ...(stopped && !failed ? { stoppedBy: c.stopKey || keyGlyph('escape') } : {}),
    };
    // The chat: the ticker stops at the command's time; a command that could not run
    // puts its queue back into the field.
    c.emit({ type: 'turn-end', end: c.lastEnd });
    if (askNow) {
      setTimeout(() => {
        c.busy = false;
        if (c.closed) { c.setBusyDrawn(false); return; }
        void c.send(INTERACTIVE_ASK, { hostAsk: true });
      }, 0);
    }
    // What the person queued meanwhile goes out now at its run's end boundary — a
    // stopped command's too, its head as a new turn after the stop; the inbox after it.
    else c.afterTurn(!stopped);
    c.deps.notify();
  }
}

// The terminal's `!!` begins: the conversation is BUSY from here — a background shell's
// wake, a turn or another client cannot take it — until its recording lands
// (`landInteractiveRun`) or the run is released (`abortInteractiveRun`). The ↑ line is
// kept at the start, as it is for a `!`; the block and the journal are the landing's.
export function startInteractiveRun(c: Conversation, line: string): WriteOutcome {
  const cmd = String(line ?? '').trim();
  if (!cmd) return { refused: 'interactiveStart: a command is required' };
  if (c.closed) return { refused: 'interactiveStart: this conversation has ended' };
  if (c.busy || c.interactiveRun) return { refused: 'interactiveStart: an answer or a command is still running — wait, or stop it with Esc' };
  const abort = new AbortController();
  c.busy = true;
  c.busyKind = 'interactive';
  pushHistory(c.prompts, encodeBangLine(2, cmd));
  c.setEmptyAnswer(false); c.setContinueOffer(false);
  c.setToolCount(0);
  c.setBusyDrawn(true);
  c.setToolLabel(`${runMark(true)} ${cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd}`);
  c.turnStartedAt = Date.now();
  c.beginSegment();
  // The terminal took the field's command when it began: the landing must not clear what
  // the person typed since (`prepared`).
  c.emit({ type: 'turn-start', kind: 'interactive', label: c.toolLabel, prepared: true });
  c.abort = abort;
  // What the keys may stop moves with the abort: the read side is told (see `runTurn`).
  c.noticeStateChange();
  c.stopKey = '';
  c.interactiveRun = { line: cmd, cwd: c.shell.cwd(), startedAt: c.turnStartedAt, abort };
  c.deps.notify();
  return { ok: true };
}

// The terminal's `!!` did not come back with a recording: let the conversation go. One
// `turn-end` says the run failed — the TUI draws the error and gives the command back to
// the field — and a second abort (a lost reply, a closed conversation) is a no-op.
export function abortInteractiveRun(c: Conversation, reason: string): WriteOutcome {
  const run = c.interactiveRun;
  if (!run) return { ok: true };
  c.interactiveRun = null;
  // The program is the person's terminal's; the brain only stops waiting for it.
  run.abort.abort();
  if (c.closed) return { ok: true };
  c.busy = false;
  c.setBusyDrawn(false);
  c.setToolLabel('');
  c.abort = null;
  c.lastEnd = { kind: 'interactive', outcome: 'failed', ms: Math.max(0, Date.now() - run.startedAt) };
  // The run left no block and no model message; the reason is the caller's to show (the
  // terminal's own words), never a journal line for a program that produced nothing.
  void reason;
  c.persist();
  c.emit({ type: 'turn-end', end: c.lastEnd });
  c.afterTurn(false);
  c.deps.notify();
  return { ok: true };
}

// The brain's half of `!!`: the terminal ran the program (``runTerminalInteractive`` in
// ./interactive.ts) and its recording comes back as data. The block, the model's copy,
// the history line, the journal lines and the host's ask are the ones an in-process run
// leaves; only the process itself ran on the person's terminal, in the directory and
// environment `shellEnv` handed over.
export async function landInteractiveRun(c: Conversation, upload: InteractiveRecord): Promise<WriteOutcome> {
  const run = c.interactiveRun;
  const cmd = (upload.argv ?? []).join(' ').trim();
  if (!cmd) return { refused: 'recordInteractive: a command is required' };
  if (!run) return { refused: 'recordInteractive: no interactive run is in flight' };
  if (cmd !== run.line) return { refused: 'recordInteractive: the recording is for another command' };
  // The exit word and the directory the run ended in are what make the block, the model
  // copy and a `cd` inside `!!` honest; a client that cannot say them is refused, and the
  // run stays in flight for its caller to abort.
  if (!upload.result || typeof upload.result !== 'object') return { refused: 'recordInteractive: the run result is required' };
  c.interactiveRun = null;
  const { maxChars } = shellLimits(c.deps.config() as { shell?: unknown });
  // The terminal already cleaned, redacted and capped its recording; the brain repeats
  // the redaction with ITS secret set (a daemon's environment may hold values the
  // terminal's does not) and keeps the same existing cap, `shell.maxChars`. The terminal
  // caps what it uploads by ITS config's value; the model copy is the brain's, re-capped
  // here.
  const recording = redactSecrets(String(upload.recording ?? ''));
  const over = Math.max(0, recording.length - maxChars);
  const result: ShellResult = {
    code: upload.result.code ?? null,
    output: over ? recording.slice(-maxChars) : recording,
    cut: over + Math.max(0, upload.result.cut ?? 0),
    timedOut: false,
    stopped: false,
    ms: Math.max(0, upload.result.ms ?? 0),
    ...(upload.result.error ? { error: upload.result.error } : {}),
    ...(upload.result.signal ? { signal: upload.result.signal } : {}),
    ...(upload.result.pwd ? { pwd: upload.result.pwd } : {}),
  };
  await runShell(c, cmd, true, {
    result,
    recorded: upload.result.recorded !== false,
    abort: run.abort,
    startedAt: run.startedAt,
    cwd: run.cwd,
  });
  return { ok: true };
}
