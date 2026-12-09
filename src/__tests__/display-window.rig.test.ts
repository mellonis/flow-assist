// The heavy-field window on a live conversation's transcript: a tool result's data
// (`raw`, up to RAW_MAX) and a view record's data (up to VIEW_DATA_MAX) are kept for
// the turn they arrived in and HEAVY_KEEP_TURNS finished ones, then let go. The window
// is the part every reader of rows feels, so its contracts are pinned here: a shed
// result a later call needs pipes from the journal's copy (and answers in words when the
// journal has none), the list is REPLACED (never a row edited where a drawn layout may
// hold it), and an open view's drawn rows survive while its record reads as its stub.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from './helpers/conversation';
import { keepPersonWork } from '../assistant/conversation-session.ts';
import { homeIn } from './helpers/session-files';
import { ScriptedModel, handoff } from './helpers/scripted';
import { HEAVY_KEEP_TURNS, SHED, type ShedMark } from '../assistant/conversation-types.ts';
import { RAW_RESULT } from '../assistant/tool-results.ts';
import { chatRows, type RowOpts } from '../views/modals';
import { renderConsole } from '../assistant/console-view.ts';
import type { ChatMsg } from '../assistant/conversation-types.ts';
import type { ChatMessage } from '../assistant/agent.ts';
import type { ViewRecord } from '../assistant/views.ts';
import type { Make } from '../loader/plugin';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

// A result's data and a block's output, both over what the display row keeps as text:
// the window is about what rides BESIDE the text, never what the person reads.
const DATA = '0123456789abcdef '.repeat(250); // 4 250 characters of raw data
const blockLines = (n: number) => Array.from({ length: 8 }, (_, i) => `line ${i} of block ${n}`).join('\n');

// A guest plugin with the two heavy shapes: a framed result with data behind it (the
// raw a later `stdinFrom` pipes) and a console block whose data is the output.
const heavy = (make: Make) => make('heavy', {
  tools: [{
    id: 'heavy',
    tools: [
      { type: 'function', function: { name: 'heavy_result', description: 'A framed result; its data rides beside it.', parameters: { type: 'object', properties: { n: { type: 'number' } } } } },
      { type: 'function', function: { name: 'heavy_view', description: 'A block with data.', parameters: { type: 'object', properties: { n: { type: 'number' } } } } },
    ],
    exec: async (name: string, args: unknown, ctx: { liveView?: (kind: string, data: unknown) => { update(d: unknown): void } }) => {
      const n = Number((args as { n?: unknown } | null)?.n ?? 0);
      if (name === 'heavy_result') return { text: `heavy result ${n}`, raw: `${n}:${DATA}` };
      if (name === 'heavy_view') {
        ctx.liveView?.('console', { command: `show ${n}`, cwd: '~', text: blockLines(n) });
        return `heavy block ${n} shown`;
      }
      throw new Error(`Unknown tool: ${name}`);
    },
  }],
});

// One turn of the rig: a result with data, a block with data, then the answer.
async function heavyTurn(rig: ReturnType<typeof conversationRig>, n: number): Promise<void> {
  rig.model.script(
    [{ tool: 'heavy_result', args: { n } }],
    [{ tool: 'heavy_view', args: { n } }],
    [{ text: `done ${n}` }],
  );
  await rig.conv.send(`turn ${n}`);
}

const rowsOf = (conv: { messages: ChatMsg[] }) => conv.messages;
const viewRecords = (messages: readonly ChatMsg[]): ViewRecord[] =>
  messages.flatMap((m) => (Array.isArray(m.views) ? (m.views as ViewRecord[]) : []));
const toolRows = (api: readonly ChatMessage[]): ChatMessage[] =>
  api.filter((m) => m.role === 'tool' && String(m.content ?? '').startsWith('OK: heavy result'));
// The blocks the window owns: the person's own `!command` rows are exempt.
const modelViews = (messages: readonly ChatMsg[]): ViewRecord[] => viewRecords(messages.filter((m) => m.role !== 'shell'));
// A saved file with every turn's heavy fields put back (a host that holds what the window
// lets go), reopened: the read-in is what the test reads.
function reopenWhole(rig: ReturnType<typeof conversationRig>): ReturnType<typeof conversationRig>['conv'] {
  const id = rig.conv.sessionId!;
  rig.conv.save();
  const file = path.join(homeIn(rig.sessionsDir!, id), `${id}.json`);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { api: ChatMessage[]; messages: ChatMsg[] };
  for (const row of saved.api) if (row.role === 'tool' && String(row.content ?? '').startsWith('OK: heavy result')) row[RAW_RESULT] = `restored:${DATA}`;
  for (const m of saved.messages) for (const rec of (Array.isArray(m.views) ? (m.views as ViewRecord[]) : [])) if (m.role !== 'shell') { rec.data = { command: 'restored', cwd: '~', text: 'restored output' }; delete rec.shed; }
  fs.writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
  return rig.open(id);
}

const rowOpts = (): RowOpts => ({ wrap: 80, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'open', detailsKey: '^o', renderers: { console: renderConsole }, now: 0, palette: {} });

test("a shed call's raw pipes from the journal intact", async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  // The call whose data a later turn pipes: the only `call_0` of the conversation.
  model.script([{ tool: 'heavy_result', args: { n: 1 } }], [{ text: 'kept it' }]);
  await rig.conv.send('keep this result');
  expect(typeof toolRows(rig.conv.api)[0]![RAW_RESULT]).toBe('string');
  // Turns with nothing heavy: the window moves past the result's turn.
  for (let n = 2; n <= 1 + HEAVY_KEEP_TURNS + 1; n++) {
    model.script([{ text: `plain ${n}` }]);
    await rig.conv.send(`turn ${n}`);
  }
  const shed = toolRows(rig.conv.api)[0]!;
  expect(shed[RAW_RESULT]).toBeUndefined();
  expect((shed[SHED] as ShedMark).raw).toBeGreaterThan(0);
  // The display keeps what the model read; the data rides in the journal.
  expect(String(shed.content)).toContain('heavy result 1');
  // A call that pipes it gets the journal's bytes unchanged: the count `wc -c` prints is
  // the length of the data the tool returned.
  const piped = `1:${DATA}`;
  model.script([{ tool: 'run_command', args: { command: 'wc -c', stdinFrom: 'call_0' } }], [{ text: 'Counted.' }]);
  const turn = rig.conv.send('pipe the old result');
  await rig.until(() => rig.pending() !== null);
  rig.answerNext(true);
  await turn;
  const counted = rig.sent(-1).filter((m) => m.role === 'tool').at(-1)!;
  expect(String(counted.content)).toMatch(new RegExp(`^\\s*${piped.length}$`, 'm'));
  // The list was not rewritten by the read: the row still reads as its stub.
  expect(toolRows(rig.conv.api)[0]![SHED]).toBeDefined();
  // The mark is the host's alone: no request carries it.
  expect(model.requests.every((r) => r.messages.every((m) => !(SHED in m)))).toBe(true);
});

test("a shed call no journal can answer reads as gone, never silence and never the bytes", async () => {
  const model = new ScriptedModel();
  // A host that keeps no journal: the data the window let go has nowhere to be read back
  // from, and the call says exactly that instead of piping nothing (or something else).
  const rig = conversationRig(model, { sessions: false, guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  model.script([{ tool: 'heavy_result', args: { n: 1 } }], [{ text: 'kept it' }]);
  await rig.conv.send('keep this result');
  for (let n = 2; n <= 1 + HEAVY_KEEP_TURNS + 1; n++) {
    model.script([{ text: `plain ${n}` }]);
    await rig.conv.send(`turn ${n}`);
  }
  expect(toolRows(rig.conv.api)[0]![RAW_RESULT]).toBeUndefined();
  model.script([{ tool: 'run_command', args: { command: 'wc -c', stdinFrom: 'call_0' } }], [{ text: 'It is gone.' }]);
  await rig.conv.send('pipe the old result');
  expect(rig.pending()).toBeNull();
  const refused = rig.sent(-1).filter((m) => m.role === 'tool').at(-1)!;
  const text = String(refused.content);
  expect(text).toStartWith('ERROR:');
  expect(text).toContain('"call_0"');
  expect(text).toContain('let go');
  expect(text).toContain('read back');
  expect(text).not.toContain(DATA.slice(0, 40));
});

test('shedding replaces the list, it never edits a row in place', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  // Three turns of blocks: the window still keeps every one of them.
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 1; n++) await heavyTurn(rig, n);
  const before = rowsOf(rig.conv);
  const commandOf = (m: ChatMsg): string | undefined => (Array.isArray(m.views) ? ((m.views as ViewRecord[])[0]?.data as { command?: string } | undefined)?.command : undefined);
  const at = before.findIndex((m) => commandOf(m) === 'show 1');
  expect(at).toBeGreaterThanOrEqual(0);
  const drawnRow = before[at]!;
  const drawnRecord = (drawnRow.views as ViewRecord[])[0]!;
  const drawnData = drawnRecord.data;
  // The next turn pushes the oldest block past the window.
  await heavyTurn(rig, HEAVY_KEEP_TURNS + 2);
  const after = rowsOf(rig.conv);
  expect(after).not.toBe(before);                       // the list is a new array
  expect(after[at]).not.toBe(drawnRow);                 // and the shed row a new object
  // The row (and record) a drawn layout holds keeps its fields: nothing was edited under it.
  expect(drawnData).toBeDefined();
  expect(drawnRecord.data).toBe(drawnData);
  expect((drawnRow.views as ViewRecord[])[0]!.shed).toBeUndefined();
  // The new record reads as its stub: the data is gone, the mark says how much.
  const shed = (after[at]!.views as ViewRecord[])[0]!;
  expect(shed.data).toBeUndefined();
  expect(shed.shed).toBeGreaterThan(0);
  // The turns inside the window kept theirs.
  const kept = viewRecords(after).filter((r) => r.data != null);
  expect(kept.length).toBe(HEAVY_KEEP_TURNS + 1);
});

test('a view record sheds its data and keeps the rows it drew', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 1; n++) await heavyTurn(rig, n);
  // What the screen made of the block while it was whole: the laid rows, and the record
  // they were drawn from (the identity contract, as test 3 pins it).
  const spans = (laid: ReturnType<typeof chatRows>): string => laid.flatMap((r) => (r.spans ?? []).map((sp) => String(sp.text ?? ''))).join('\n');
  const drawnRows = chatRows(rowsOf(rig.conv), rowOpts());
  expect(spans(drawnRows)).toContain('line 0 of block 1');
  const commandOf = (m: ChatMsg): unknown => (Array.isArray(m.views) ? ((m.views as ViewRecord[])[0]?.data as { command?: string } | undefined)?.command : undefined);
  const drawnRecord = (rowsOf(rig.conv).find((m) => commandOf(m) === 'show 1')!.views as ViewRecord[])[0]!;
  const drawnData = drawnRecord.data;
  await heavyTurn(rig, HEAVY_KEEP_TURNS + 2);
  // Neither the laid rows nor the record they were drawn from is touched: the block the
  // screen shows stands, and the shed row is a new object with its own record.
  expect(spans(drawnRows)).toContain('line 0 of block 1');
  expect(drawnRecord.data).toBe(drawnData);
  // The record reads as its stub now: the block still has a row, the output does not.
  const laid1 = chatRows(rowsOf(rig.conv), rowOpts());
  const laid = spans(laid1);
  expect(laid).not.toContain('line 0 of block 1');
  expect(laid).toContain('no longer kept');
  expect(laid).toContain('console');
  // The stub stands in the block's place, and draws no outcome mark it no longer has.
  const stub = laid1.find((r) => (r.spans ?? []).some((sp) => String(sp.text ?? '').includes('no longer kept')));
  expect(stub).toBeDefined();
  expect((stub as { consoleMark?: unknown }).consoleMark).toBeUndefined();
});

test('heavy fields stop at HEAVY_KEEP_TURNS', async () => {
  expect(HEAVY_KEEP_TURNS).toBe(2);
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= 10; n++) await heavyTurn(rig, n);
  const newest = rig.conv.turn;
  expect(newest).toBe(10);
  // The model's history: the newest HEAVY_KEEP_TURNS + 1 turns keep a result's raw; older
  // ones carry the mark and nothing else.
  const results = toolRows(rig.conv.api);
  expect(results.length).toBe(newest);
  for (const [i, row] of results.entries()) {
    const n = i + 1;
    if (n > newest - (HEAVY_KEEP_TURNS + 1)) {
      expect(typeof row[RAW_RESULT]).toBe('string');
      expect(row[SHED]).toBeUndefined();
    } else {
      expect(row[RAW_RESULT]).toBeUndefined();
      expect((row[SHED] as ShedMark).raw).toBeGreaterThan(0);
    }
  }
  // The transcript: the same window over a block's data, counted in turns.
  const views = viewRecords(rowsOf(rig.conv));
  expect(views.length).toBe(newest);
  const keeping = views.filter((r) => r.data != null);
  expect(keeping.length).toBe(HEAVY_KEEP_TURNS + 1);
  for (const rec of views) {
    const older = Number(rec.turn) <= newest - (HEAVY_KEEP_TURNS + 1);
    if (older) {
      expect(rec.data).toBeUndefined();
      expect(rec.shed).toBeGreaterThan(0);
    } else {
      expect(rec.data).toBeDefined();
      expect(rec.shed).toBeUndefined();
    }
  }
});

test("a restored child keeps its finished turns' heavy fields", async () => {
  const model = new ScriptedModel();
  const kid = model.when((req) => String(req.messages.find((m) => m.role === 'system')?.content ?? '').includes("The person's task: weigh things"));
  // Two finished turns, each with a framed result whose data rides beside it, then the wake.
  kid.script(
    [{ tool: 'heavy_result', args: { n: 1 } }], [{ text: 'weighed 1' }],
    [{ tool: 'heavy_result', args: { n: 2 } }], [{ text: 'weighed 2' }],
    [{ text: 'woke' }],
  );
  const rig = conversationRig(model, { inbox: true, guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false }, backgroundFollowUp: false } });
  keepPersonWork(rig.conv, 'go');
  const began = rig.conv.startChild({ kind: 'subagent', label: 'weigher', prompt: 'weigh things', by: 'model' }, rig.conv.ensureSessionId());
  if ('refused' in began) throw new Error(`refused: ${began.refused}`);
  const first = began.run();
  await rig.until(() => toolRows(began.child.api).length === 1 && began.child.idle, 5_000);
  await first;
  // A second turn of its own, so two finished turns stand beside the wake's.
  began.child.receive('weigh it again');
  await rig.until(() => toolRows(began.child.api).length === 2 && began.child.idle, 5_000);
  expect(toolRows(began.child.api)).toHaveLength(2);
  // The child rides the state file whole, and opening the session rebuilds it under the
  // same heavy window a session's own history is read in with: its two finished turns are
  // inside the window, so their data is here — and the window's seed says where the cut is.
  rig.conv.save();
  const opened = rig.open(rig.conv.sessionId!);
  const restored = [...opened.children][0]!;
  const restoredRows = toolRows(restored.api);
  expect(restoredRows).toHaveLength(2);
  for (const row of restoredRows) { expect(typeof row[RAW_RESULT]).toBe('string'); expect(row[SHED]).toBeUndefined(); }
  // The window's places are seeded from the child's own history: both of its turns begin
  // in the ring, so the first turn after the open moves the cut by one turn.
  expect(restored.apiStarts).toHaveLength(2);
  // The next turn's end moves the window by ONE turn: the restored turns keep their data
  // instead of being let go whole at the first turn's end.
  restored.receive('go on');
  await rig.until(() => restored.idle, 5_000);
  expect(toolRows(restored.api)).toHaveLength(2);
  for (const row of toolRows(restored.api)) { expect(typeof row[RAW_RESULT]).toBe('string'); expect(row[SHED]).toBeUndefined(); }
});

test('a session file that holds every turn is read in with its window', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 2; n++) await heavyTurn(rig, n);
  // A session file may hold every turn's data. The read-in cuts it by the save's own
  // turn rule, so opening one never loads an unbounded tail.
  const reopened = reopenWhole(rig);
  const results = toolRows(reopened.api);
  expect(results.length).toBe(HEAVY_KEEP_TURNS + 2);
  expect(results[0]![RAW_RESULT]).toBeUndefined();
  expect((results[0]![SHED] as ShedMark).raw).toBeGreaterThan(0);
  for (const row of results.slice(-(HEAVY_KEEP_TURNS + 1))) expect(typeof row[RAW_RESULT]).toBe('string');
  const views = viewRecords(reopened.messages);
  expect(views.length).toBe(HEAVY_KEEP_TURNS + 2);
  expect(views[0]!.data).toBeUndefined();
  expect(views[0]!.shed).toBeGreaterThan(0);
  for (const rec of views.slice(-(HEAVY_KEEP_TURNS + 1))) expect(rec.data).toBeDefined();
});


test('a restored window keeps its newest turns through the next turn', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 2; n++) await heavyTurn(rig, n);
  const reopened = reopenWhole(rig);
  // The read-in keeps the newest HEAVY_KEEP_TURNS + 1 turns beside the live one.
  expect(modelViews(reopened.messages).filter((r) => r.data != null)).toHaveLength(HEAVY_KEEP_TURNS + 1);
  // The next turn's end moves the window by ONE turn — the seeded places say where the
  // read-in cut, so the restored tail is not shed whole.
  await heavyTurn(rig, HEAVY_KEEP_TURNS + 3);
  const results = toolRows(reopened.api);
  expect(results).toHaveLength(HEAVY_KEEP_TURNS + 3);
  const keptRawRows = results.filter((r) => typeof r[RAW_RESULT] === 'string');
  expect(keptRawRows).toHaveLength(HEAVY_KEEP_TURNS + 1);
  expect(typeof results.at(-1)![RAW_RESULT]).toBe('string');
  const views = modelViews(reopened.messages);
  expect(views.filter((r) => r.data != null)).toHaveLength(HEAVY_KEEP_TURNS + 1);
  expect(views.at(-1)!.data).toBeDefined();
  // The two oldest turns are the ones the window has moved past.
  expect(results[0]![SHED]).toBeDefined();
  expect(results[1]![SHED]).toBeDefined();
});

test('a compaction does not move the window onto the live turn', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 1; n++) await heavyTurn(rig, n);
  await rig.idle();
  // A compaction replaces the history: the old turn places must not outlive it.
  model.script([{ text: handoff('HANDED-OFF') }]);
  rig.conv.compact();
  await rig.until(() => rig.conv.messages.some((m) => m.role === 'note' && String(m.content).includes('compacted')));
  await rig.idle();
  // The first turn after it keeps its own result's data — a stale cut would shed it.
  await heavyTurn(rig, HEAVY_KEEP_TURNS + 2);
  const live = toolRows(rig.conv.api).at(-1)!;
  expect(typeof live[RAW_RESULT]).toBe('string');
  expect(live[SHED]).toBeUndefined();
  const views = modelViews(rowsOf(rig.conv));
  expect(views.at(-1)!.data).toBeDefined();
  expect(views.at(-1)!.shed).toBeUndefined();
});

test('a turn number that restarts after a restore does not widen the window', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 1; n++) await heavyTurn(rig, n);
  const id = rig.conv.sessionId!;
  rig.conv.save();
  const reopened = rig.open(id); // its turn counter restarts
  // The new turn is stamped turn 1 — the same number the saved first turn carries.
  expect(reopened.turn).toBe(0);
  await heavyTurn(rig, HEAVY_KEEP_TURNS + 2);
  expect(reopened.turn).toBe(1);
  const views = modelViews(reopened.messages);
  expect(views).toHaveLength(HEAVY_KEEP_TURNS + 2);
  // The live turn and the two saved turns before it keep theirs; the saved turn that
  // shares the live turn's number is older and is let go.
  expect(views.filter((r) => r.data != null)).toHaveLength(HEAVY_KEEP_TURNS + 1);
  expect(views.at(-1)!.data).toBeDefined();
  expect(views[0]!.shed).toBeGreaterThan(0);
});

test('a !command is not a turn for the window, on either side', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 1; n++) await heavyTurn(rig, n);
  await rig.conv.runShell('echo hi');
  await heavyTurn(rig, HEAVY_KEEP_TURNS + 2);
  // The live window counts turns alone: the command begins none, so the newest three
  // turns keep their data and only the first is let go.
  const views = modelViews(rowsOf(rig.conv));
  expect(views.filter((r) => r.data != null)).toHaveLength(HEAVY_KEEP_TURNS + 1);
  // The read-in decides turns the same way: the command's line begins no turn, so the
  // second turn's raw is still inside the window.
  rig.conv.save();
  const reopened = rig.open(rig.conv.sessionId!);
  const results = toolRows(reopened.api);
  expect(reopened.api.some((m) => m.role === 'shell')).toBe(true);
  expect(typeof results[1]![RAW_RESULT]).toBe('string');
  expect((results[0]![SHED] as ShedMark).raw).toBeGreaterThan(0);
});

test("the person's own !command block is never shed", async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  await rig.conv.runShell('echo mine');
  // Enough turns to move the window far past the command's own.
  for (let n = 1; n <= HEAVY_KEEP_TURNS + 2; n++) await heavyTurn(rig, n);
  const shell = rowsOf(rig.conv).filter((m) => m.role === 'shell');
  expect(shell).toHaveLength(1);
  const block = (shell[0]!.views as ViewRecord[])[0]!;
  // The output is the person's scrollback: it keeps its data and no mark.
  expect(String((block.data as { text?: string }).text)).toContain('mine');
  expect(block.shed).toBeUndefined();
  // A model's block past the window is shed all the same.
  expect(modelViews(rowsOf(rig.conv)).some((r) => typeof r.shed === 'number')).toBe(true);
});
