import { expect, test } from 'bun:test';
import { createPlan, planReminder } from '../plan.ts';
import { journalReceipts } from '../receipts.ts';
import { callEndEvent } from '../journal.ts';
import { assembleToolRegistry, chatToolDefs, execChatTool, resetProcessPlan } from '../../loader/tools.ts';
import { toolArgsError } from '../tool-args.ts';

// A claim's refs resolve against the rows a journal would hold (../receipts.ts): one
// recorded call with its result per id.
const recorded = (...ids: string[]) =>
  journalReceipts(ids.map((id) => callEndEvent({ id, name: 'run_command', args: {}, outcome: 'ok', detail: 'ran' }, {})));

// A plan item names its source. These tests keep the behavior of a source-less plan by
// naming the explicit "not from the design" marker.
const noSource = (text: string) => ({ text, source: '<no source>' });

test('a plan is its own: two of them never see each other', () => {
  const a = createPlan();
  const b = createPlan();
  a.exec({ action: 'add', items: [noSource('read the diff'), noSource('run the tests')] });
  expect(a.snapshot().map((t) => t.text)).toEqual(['read the diff', 'run the tests']);
  expect(b.snapshot()).toEqual([]);
  // Ids are per plan too.
  b.exec({ action: 'add', text: 'unrelated', source: '<no source>' });
  expect(b.snapshot()[0]!.id).toBe('t1');
});

test('reset empties the plan and restarts its ids', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('one'), noSource('two')] });
  plan.reset();
  expect(plan.snapshot()).toEqual([]);
  plan.exec({ action: 'add', text: 'fresh', source: '<no source>' });
  expect(plan.snapshot()).toEqual([{ id: 't1', text: 'fresh', status: 'pending' }]);
});

test('a snapshot is a copy: a renderer cannot change the plan', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'one', source: '<no source>' });
  plan.snapshot()[0]!.status = 'done';
  expect(plan.snapshot()[0]!.status).toBe('pending');
});

test('notify fires on a change and not on a read', () => {
  const plan = createPlan();
  let n = 0;
  plan.exec({ action: 'list' }, () => n++);
  expect(n).toBe(0);
  plan.exec({ action: 'add', text: 'one', source: '<no source>' }, () => n++);
  plan.exec({ action: 'start', text: 'one' }, () => n++);
  expect(n).toBe(2);
});

test('the todo tool writes to the plan in its context, not to a shared one', async () => {
  // `execChatTool` dispatches through the registry singleton: assemble it HERE, so
  // this test does not depend on an earlier test file having done so and cannot fail
  // when run alone.
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
  const mine = createPlan();
  const theirs = createPlan();
  await execChatTool('todo', { action: 'add', text: 'mine', source: '<no source>' }, { plan: mine });
  await execChatTool('todo', { action: 'add', text: 'theirs', source: '<no source>' }, { plan: theirs });
  expect(mine.snapshot().map((t) => t.text)).toEqual(['mine']);
  expect(theirs.snapshot().map((t) => t.text)).toEqual(['theirs']);
});

test('the model reads the plan in its own order, each item by its id and state', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('read the diff'), noSource('run the tests'), noSource('write the summary')] });
  plan.exec({ action: 'complete', id: 't3', evidence: ['call_1'] }, undefined, recorded('call_1'));
  plan.exec({ action: 'start', text: 'run the tests' });
  // Plan order, never grouped by state; ids, never a position on screen.
  expect(plan.exec({ action: 'list' })).toBe([
    '☐ t1 · read the diff (pending)',
    '⊟ t2 · run the tests (in progress)',
    '☑ t3 · write the summary (done)',
  ].join('\n'));
});

test('a replaced plan starts its ids fresh; items kept by text keep theirs', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b'), noSource('c'), noSource('d'), noSource('e')] });
  plan.exec({ action: 'set', todos: [{ ...noSource('b'), status: 'done', evidence: ['call_1'] }, noSource('x')] }, undefined, recorded('call_1'));
  // b keeps t2; the new item takes the next id of THIS plan.
  expect(plan.snapshot().map((t) => t.id)).toEqual(['t2', 't6']);
  // A list that shares no item with the plan is a new plan: t1 again.
  plan.exec({ action: 'set', todos: [noSource('first'), noSource('second')] });
  expect(plan.snapshot().map((t) => t.id)).toEqual(['t1', 't2']);
});

test('ids are never reused within a plan', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  plan.exec({ action: 'remove', id: 't2' });
  plan.exec({ action: 'add', text: 'c', source: '<no source>' });
  expect(plan.snapshot().map((t) => t.id)).toEqual(['t1', 't3']);
});

test('an item is found by its exact text, not by a fragment of it', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('item 32'), noSource('item 33')] });
  expect(plan.exec({ action: 'start', text: '33' })).toContain('not found');
  expect(plan.exec({ action: 'start', text: 'Item 33' })).toContain('t2 · item 33 (in progress)');
});

test('a plan saved with numeric ids loads, and the model may still name them by number', () => {
  const plan = createPlan();
  plan.load([{ id: 5, text: 'old five', status: 'pending' }, { id: 7, text: 'old seven', status: 'completed' }]);
  expect(plan.snapshot()).toEqual([
    { id: 't5', text: 'old five', status: 'pending' },
    { id: 't7', text: 'old seven', status: 'done' },
  ]);
  expect(plan.exec({ action: 'start', id: 5 })).toContain('t5 · old five (in progress)');
  plan.exec({ action: 'add', text: 'new', source: '<no source>' });
  expect(plan.snapshot().at(-1)!.id).toBe('t8');
});

test('the reminder is due while work is pending and nothing is in progress', () => {
  const plan = createPlan();
  expect(planReminder(plan)).toBeNull();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  expect(planReminder(plan)).toContain('todo');
  plan.exec({ action: 'start', id: 't1' });
  expect(planReminder(plan)).toBeNull();
  plan.exec({ action: 'set', todos: [{ ...noSource('a'), status: 'done', evidence: ['call_1'] }, { ...noSource('b'), status: 'done', evidence: ['call_1'] }] }, undefined, recorded('call_1'));
  expect(planReminder(plan)).toBeNull();
});

test('the todo schema takes an id as a string or an integer, and a number n names t<n>', () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
  const def = chatToolDefs().find((t) => t.function.name === 'todo')!;
  expect(toolArgsError('todo', def.function.parameters, { action: 'start', id: 't3' })).toBeNull();
  expect(toolArgsError('todo', def.function.parameters, { action: 'complete', id: 5 })).toBeNull();
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b'), noSource('c'), noSource('d'), noSource('e')] });
  expect(plan.exec({ action: 'complete', id: 5, evidence: ['call_1'] }, undefined, recorded('call_1'))).toContain('☑ t5 · e (done)');
});

test('a set that only re-cases an item keeps its id', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('plan it'), noSource('read the diff'), noSource('run the tests')] });
  // The first item dropped, the others re-cased: they are the same items, so this is
  // not a new plan and their ids stay.
  plan.exec({ action: 'set', todos: [{ ...noSource('Read the diff'), status: 'done', evidence: ['call_1'] }, noSource('Run the tests')] }, undefined, recorded('call_1'));
  expect(plan.snapshot()).toEqual([
    { id: 't2', text: 'Read the diff', status: 'done', evidence: ['call_1'] },
    { id: 't3', text: 'Run the tests', status: 'pending' },
  ]);
});

test('complete without evidence is refused', async () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('ship it')] });
  // Evidence named but no resolver reached the call: the claim is refused, and the
  // message says what is missing — something to resolve the named refs against.
  expect(plan.exec({ action: 'complete', id: 't1', evidence: ['call_1'] })).toBe(
    `Plan item cannot be marked done: evidence was named but no conversation journal is reachable to resolve it against.\n${plan.exec({ action: 'list' })}`,
  );
  // No evidence named at all — the refusal asks for the tool call that finished it.
  const withoutRefs = plan.exec({ action: 'complete', id: 't1' }, undefined, recorded('call_1'));
  expect(withoutRefs).toBe(
    `Plan item cannot be marked done without evidence — name the tool call that finished it.\n${plan.exec({ action: 'list' })}`,
  );
  expect(withoutRefs).toContain('☐ t1 · ship it (pending)'); // the plan rendered after the message
  // A bare `todo` call — no conversation, any evidence — refuses `done` the same way.
  // The fallback plan is the process's own (resetProcessPlan): this test drives it
  // deliberately and empties it again below.
  resetProcessPlan();
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
  await execChatTool('todo', { action: 'add', text: 'bare claim', source: '<no source>' }, {});
  const bare = await execChatTool('todo', { action: 'complete', text: 'bare claim', evidence: ['call_1'] }, {});
  expect(bare).toContain('Plan item cannot be marked done: evidence was named but no conversation journal is reachable');
  const bareUnnamed = await execChatTool('todo', { action: 'complete', text: 'bare claim' }, {});
  expect(bareUnnamed).toContain('cannot be marked done without evidence');
  await execChatTool('todo', { action: 'clear' }, {});
  expect(plan.snapshot()).toEqual([{ id: 't1', text: 'ship it', status: 'pending' }]);
});

test('an unresolvable reference refuses and leaves the plan untouched', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('ship it')] });
  plan.exec({ action: 'start', id: 't1' });
  const before = plan.snapshot();
  const out = plan.exec({ action: 'complete', id: 't1', evidence: ['call_ghost'] }, undefined, recorded('call_1'));
  // The refusal is in the resolver's own words, and the plan is rendered after it.
  expect(out).toContain('no recorded tool call "call_ghost"');
  expect(out).toContain('⊟ t1 · ship it (in progress)'); // the plan rendered after the message
  expect(plan.snapshot()).toEqual(before);
});

test('a resolvable reference completes the item and stores it', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('ship it')] });
  // A lone string reads as a list of one.
  const out = plan.exec({ action: 'complete', id: 't1', evidence: 'call_1' }, undefined, recorded('call_1'));
  expect(out).toContain('☑ t1 · ship it (done)');
  expect(plan.snapshot()).toEqual([{ id: 't1', text: 'ship it', status: 'done', evidence: ['call_1'] }]);
});

test('a batch set with one bad reference changes nothing', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  plan.exec({ action: 'start', id: 't1' });
  const before = plan.snapshot();
  const out = plan.exec({ action: 'set', todos: [
    { ...noSource('a'), status: 'done', evidence: ['call_1'] },
    { ...noSource('b'), status: 'done', evidence: ['call_ghost'] },
  ] }, undefined, recorded('call_1'));
  expect(out).toContain('no recorded tool call "call_ghost"');
  expect(plan.snapshot()).toEqual(before);
});

test('one item\'s evidence list mixes answered and unanswered refs — it refuses on the unanswered one', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('ship it')] });
  plan.exec({ action: 'start', id: 't1' });
  const before = plan.snapshot();
  // The answered ref before the unanswered one earns nothing: the claim is refused whole.
  const out = plan.exec({ action: 'complete', id: 't1', evidence: ['call_1', 'call_ghost'] }, undefined, recorded('call_1'));
  expect(out).toContain('no recorded tool call "call_ghost"');
  expect(plan.snapshot()).toEqual(before);
});

test('several claims naming unanswered refs refuse in entry order — the first names the refusal', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  const out = plan.exec({ action: 'set', todos: [
    { ...noSource('a'), status: 'done', evidence: ['call_ghost'] },
    { ...noSource('b'), status: 'done', evidence: ['call_ghoul'] },
  ] }, undefined, recorded());
  expect(out).toContain('no recorded tool call "call_ghost"');
  expect(out).not.toContain('call_ghoul');
  expect(plan.snapshot()).toEqual([
    { id: 't1', text: 'a', status: 'pending' },
    { id: 't2', text: 'b', status: 'pending' },
  ]);
});

test('entries mix the two evidence shapes — one id, a list of ids — and both claim the same way', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  // One answered id in string shape and one in list shape: both store their refs.
  plan.exec({ action: 'set', todos: [
    { ...noSource('a'), status: 'done', evidence: 'call_1' },
    { ...noSource('b'), status: 'done', evidence: ['call_2'] },
  ] }, undefined, recorded('call_1', 'call_2'));
  expect(plan.snapshot()).toEqual([
    { id: 't1', text: 'a', status: 'done', evidence: ['call_1'] },
    { id: 't2', text: 'b', status: 'done', evidence: ['call_2'] },
  ]);
  // The string shape refuses exactly as the list shape does.
  const plan2 = createPlan();
  plan2.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  const out = plan2.exec({ action: 'set', todos: [
    { ...noSource('a'), status: 'done', evidence: 'call_1' },
    { ...noSource('b'), status: 'done', evidence: 'call_ghost' },
  ] }, undefined, recorded('call_1'));
  expect(out).toContain('no recorded tool call "call_ghost"');
  expect(plan2.snapshot()).toEqual([
    { id: 't1', text: 'a', status: 'pending' },
    { id: 't2', text: 'b', status: 'pending' },
  ]);
});

test('an already-done item re-listed in set keeps its receipt', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a'), noSource('b')] });
  plan.exec({ action: 'complete', id: 't1', evidence: ['call_1'] }, undefined, recorded('call_1'));
  // A re-list is not a transition: the done item needs no new evidence and the refs it
  // stands on survive.
  plan.exec({ action: 'set', todos: [{ ...noSource('a'), status: 'done' }, noSource('b')] }, undefined, recorded('call_1'));
  expect(plan.snapshot()).toEqual([
    { id: 't1', text: 'a', status: 'done', evidence: ['call_1'] },
    { id: 't2', text: 'b', status: 'pending' },
  ]);
});

test('evidence survives load', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [noSource('a')] });
  plan.exec({ action: 'complete', id: 't1', evidence: ['call_1', 'call_2'] }, undefined, recorded('call_1', 'call_2'));
  const saved = plan.snapshot();
  const fresh = createPlan();
  fresh.load(saved);
  expect(fresh.snapshot()).toEqual(saved);
  expect(fresh.snapshot()[0]!.evidence).toEqual(['call_1', 'call_2']);
  // A saved plan's numeric ids carry their evidence too — and an already-done item
  // loaded back needs no new one.
  const fromDisk = createPlan();
  fromDisk.load([{ id: 5, text: 'old five', status: 'done', evidence: ['call_9'] }]);
  expect(fromDisk.snapshot()).toEqual([{ id: 't5', text: 'old five', status: 'done', evidence: ['call_9'] }]);
  expect(fromDisk.exec({ action: 'list' })).toContain('☑ t5 · old five (done)');
});

test('an entry names its source — add, set and update refuse one that does not', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'one', source: '<no source>' }] });
  const before = plan.snapshot();
  const missing = 'Plan items name their source';
  // Every entry that creates or changes an item names its source: a silent default is
  // not allowed, so no rewrite can quietly erase a link.
  expect(plan.exec({ action: 'add', items: [{ text: 'two' }] })).toContain(missing);
  expect(plan.snapshot()).toEqual(before);
  expect(plan.exec({ action: 'add', text: 'two' })).toContain(missing);
  expect(plan.snapshot()).toEqual(before);
  expect(plan.exec({ action: 'set', todos: [{ text: 'one' }] })).toContain(missing);
  expect(plan.snapshot()).toEqual(before);
  expect(plan.exec({ action: 'update', id: 't1', text: 'renamed' })).toContain(missing);
  expect(plan.snapshot()).toEqual(before);
});

test('`<no source>` is an explicit marker: the item stores none and echoes none', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'not from the design', source: '<No Source>' });
  expect(plan.snapshot()).toEqual([{ id: 't1', text: 'not from the design', status: 'pending' }]);
  expect(plan.exec({ action: 'list' })).toBe('☐ t1 · not from the design (pending)');
});

test('a plain string add entry is refused — a source is named, not defaulted', () => {
  const plan = createPlan();
  const out = plan.exec({ action: 'add', items: ['read the diff'] });
  expect(out).toContain('Plan items name their source');
  expect(plan.snapshot()).toEqual([]);
});

test('an entry with no text is refused as such, not as a missing source', () => {
  const plan = createPlan();
  const noText = 'text is required';
  // Text is checked before source: an entry that names no item cannot be answered
  // with the source rule, which is about an item that does exist.
  expect(plan.exec({ action: 'add', items: [null] })).toContain(noText);
  expect(plan.exec({ action: 'add', items: [''] })).toContain(noText);
  expect(plan.exec({ action: 'add', items: [{ text: '   ', source: '<no source>' }] })).toContain(noText);
  expect(plan.snapshot()).toEqual([]);
});

test("the list echoes each item's source", () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'count it', source: 'the unread counter' }] });
  expect(plan.exec({ action: 'list' })).toContain('[← the unread counter]');
});

test('a source longer than 120 characters is refused', () => {
  const plan = createPlan();
  const before = plan.snapshot();
  const out = plan.exec({ action: 'add', text: 'one', source: 'x'.repeat(121) });
  expect(out).toContain('too long');
  expect(plan.snapshot()).toEqual(before);
  // The clamp is 120 characters after trim: exactly 120 fits.
  expect(plan.exec({ action: 'add', items: [{ text: 'fits', source: `  ${'x'.repeat(120)}  ` }] })).toContain('Added 1');
});

test('an item keeps its source across save and load, and a legacy item loads without one', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'count it', source: 'the unread counter' }] });
  const saved = plan.snapshot();
  const fresh = createPlan();
  fresh.load(saved);
  expect(fresh.snapshot()).toEqual(saved);
  expect(fresh.snapshot()[0]!.source).toBe('the unread counter');
  // A session saved before sources existed carries no key, and load adds none.
  const legacy = createPlan();
  legacy.load([{ id: 't1', text: 'x', status: 'done' }]);
  expect(legacy.snapshot()).toEqual([{ id: 't1', text: 'x', status: 'done' }]);
});

test("a dropped item's source becomes an unassigned promise", () => {
  // `remove`: the source the item carried returns as an open record, with its text.
  const removed = createPlan();
  removed.exec({ action: 'add', items: [{ text: 'count it', source: 'the unread counter' }] });
  removed.exec({ action: 'remove', id: 't1' });
  expect(removed.promises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
  expect(removed.exec({ action: 'list' })).toBe(
    'Plan is empty — add items with todo action=add.\nUnassigned promises:\n◇ the unread counter — count it',
  );
  // `set` that omits the text: the omitted item leaves its source behind; the kept
  // item carries its own.
  const omitted = createPlan();
  omitted.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the count chip' },
  ] });
  omitted.exec({ action: 'set', todos: [{ text: 'draw it', source: 'the count chip' }] });
  expect(omitted.promises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
  // `clear`: every sourced item that was not done leaves its source.
  const cleared = createPlan();
  cleared.exec({ action: 'add', items: [{ text: 'count it', source: 'the unread counter' }] });
  cleared.exec({ action: 'clear' });
  expect(cleared.snapshot()).toEqual([]);
  expect(cleared.promises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
});

test("an item naming a promise's source claims it back", () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'count it', source: 'the unread counter' }] });
  plan.exec({ action: 'remove', id: 't1' });
  expect(plan.promises()).toHaveLength(1);
  // A real source claims its open record — the promise belongs to the plan again.
  plan.exec({ action: 'add', text: 'count it again', source: 'the unread counter' });
  expect(plan.promises()).toEqual([]);
  expect(plan.exec({ action: 'list' })).not.toContain('Unassigned promises');
  // The claim matches a source ignoring case, as a target does.
  plan.exec({ action: 'remove', id: 't1' });
  plan.exec({ action: 'add', text: 'count it once more', source: 'The Unread Counter' });
  expect(plan.promises()).toEqual([]);
});

test('an update to <no source> releases its source to the inventory', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'count it', source: 'the unread counter' });
  plan.exec({ action: 'update', id: 't1', text: 'count the unread items', source: '<no source>' });
  expect(plan.snapshot()[0]!.source).toBeUndefined();
  // The promise keeps the text the item carried while it answered to the source.
  expect(plan.promises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
});

test('moving to another source releases the old one', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'count it', source: 'the unread counter' });
  plan.exec({ action: 'update', id: 't1', text: 'count it', source: 'the count chip' });
  expect(plan.snapshot()[0]!.source).toBe('the count chip');
  expect(plan.promises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
  // A source another live item still carries is not unassigned.
  const shared = createPlan();
  shared.exec({ action: 'add', items: [
    { text: 'a', source: 'one design line' },
    { text: 'b', source: 'one design line' },
  ] });
  shared.exec({ action: 'update', id: 't1', text: 'a', source: 'another design line' });
  expect(shared.promises()).toEqual([]);
});

test('a done item leaves no promise behind', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'ship it', source: 'the unread counter' });
  plan.exec({ action: 'complete', id: 't1', evidence: ['call_1'] }, undefined, recorded('call_1'));
  plan.exec({ action: 'remove', id: 't1' });
  expect(plan.promises()).toEqual([]);
  // The same on `clear`: a finished source is closed by its claim, not unassigned.
  const cleared = createPlan();
  cleared.exec({ action: 'add', text: 'ship it', source: 'the unread counter' });
  cleared.exec({ action: 'complete', id: 't1', evidence: ['call_1'] }, undefined, recorded('call_1'));
  cleared.exec({ action: 'clear' });
  expect(cleared.promises()).toEqual([]);
  // And on a `set` that omits the done item.
  const omitted = createPlan();
  omitted.exec({ action: 'add', items: [
    { text: 'ship it', source: 'the unread counter' },
    { text: 'draw it', source: 'the count chip' },
  ] });
  omitted.exec({ action: 'complete', id: 't1', evidence: ['call_1'] }, undefined, recorded('call_1'));
  omitted.exec({ action: 'set', todos: [{ text: 'draw it', source: 'the count chip' }] });
  expect(omitted.promises()).toEqual([]);
});

test('a decision closes a promise and keeps its reason, the record stays', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the count chip' },
  ] });
  plan.exec({ action: 'remove', id: 't1' });
  plan.exec({ action: 'remove', id: 't2' });
  // Resolve by source, exactly.
  expect(plan.exec({ action: 'decide', text: 'the unread counter', reason: 'the counter is cut by design' }))
    .toContain('the unread counter');
  expect(plan.promises()).toEqual([
    { source: 'the unread counter', text: 'count it', decision: 'the counter is cut by design' },
    { source: 'the count chip', text: 'draw it' },
  ]);
  // A closed record is not listed; the open one still is.
  const listed = plan.exec({ action: 'list' });
  expect(listed).toContain('Unassigned promises:\n◇ the count chip — draw it');
  expect(listed).not.toContain('◇ the unread counter');
  // Resolve by the promise's text, ignoring case.
  plan.exec({ action: 'decide', text: 'Draw It', reason: 'the chip is enough' });
  expect(plan.promises()[1]!.decision).toBe('the chip is enough');
  expect(plan.exec({ action: 'list' })).not.toContain('Unassigned promises');
});

test('deciding on nothing named is refused, and a decision without a reason is refused', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'count it', source: 'the unread counter' });
  plan.exec({ action: 'remove', id: 't1' });
  const inventory = 'Unassigned promises:\n◇ the unread counter — count it';
  expect(plan.exec({ action: 'decide', text: 'no such promise', reason: 'because' }))
    .toBe(`No unassigned promise named "no such promise".\n${inventory}`);
  expect(plan.exec({ action: 'decide', text: 'the unread counter' }))
    .toBe(`A decision names its reason — say why this promise needs no task.\n${inventory}`);
  // Neither refusal changed the record.
  expect(plan.promises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
});

test('removing one of two items sharing a source leaves no promise while the other carries it', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the unread counter' },
  ] });
  plan.exec({ action: 'remove', id: 't1' });
  // The sibling still answers to the source, so nothing is unassigned.
  expect(plan.promises()).toEqual([]);
  expect(plan.exec({ action: 'list' })).not.toContain('Unassigned promises');
});

test('two items sharing a source leave one promise when both drop', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the unread counter' },
  ] });
  plan.exec({ action: 'remove', id: 't1' });
  expect(plan.promises()).toEqual([]); // the other item still carries it
  plan.exec({ action: 'remove', id: 't2' });
  // Both gone: one record per source, with the last text.
  expect(plan.promises()).toEqual([{ source: 'the unread counter', text: 'draw it' }]);
  // `clear` drops both at once and leaves the same one record.
  const cleared = createPlan();
  cleared.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the unread counter' },
  ] });
  cleared.exec({ action: 'clear' });
  expect(cleared.promises()).toEqual([{ source: 'the unread counter', text: 'draw it' }]);
});

test('a decided promise whose source reappears is a new promise — the decision is not swallowed', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'count it', source: 'the unread counter' });
  plan.exec({ action: 'remove', id: 't1' });
  plan.exec({ action: 'decide', text: 'the unread counter', reason: 'the counter is cut by design' });
  const closed = plan.promises()[0]!;
  expect(closed.decision).toBe('the counter is cut by design');
  // The source comes back on an item: the claim leaves the closed record alone.
  plan.exec({ action: 'add', text: 'count it after all', source: 'the unread counter' });
  expect(plan.promises()).toEqual([closed]);
  // Leaving again opens a NEW record beside the decision.
  plan.exec({ action: 'remove', id: 't1' });
  expect(plan.promises()).toEqual([closed, { source: 'the unread counter', text: 'count it after all' }]);
});

test('list shows the open promises under the plan, in the order they were left', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the count chip' },
  ] });
  plan.exec({ action: 'remove', id: 't2' });
  plan.exec({ action: 'remove', id: 't1' });
  expect(plan.exec({ action: 'list' })).toBe([
    'Plan is empty — add items with todo action=add.',
    'Unassigned promises:',
    '◇ the count chip — draw it',
    '◇ the unread counter — count it',
  ].join('\n'));
});

test('a crafted save with two records for one source loads one — the first', () => {
  const plan = createPlan();
  plan.load([], [
    { source: 'the unread counter', text: 'count it' },
    { source: 'the unread counter', text: 'count it again', decision: 'cut by design' },
    { source: 'the quiet line', text: 'draw it' },
  ]);
  expect(plan.promises()).toEqual([
    { source: 'the unread counter', text: 'count it' },
    { source: 'the quiet line', text: 'draw it' },
  ]);
});

test('openPromises is what a renderer lists: open records only', () => {
  const plan = createPlan();
  plan.exec({ action: 'add', text: 'count it', source: 'the unread counter' });
  plan.exec({ action: 'remove', id: 't1' });
  expect(plan.openPromises()).toEqual([{ source: 'the unread counter', text: 'count it' }]);
  plan.exec({ action: 'decide', text: 'the unread counter', reason: 'cut by design' });
  expect(plan.openPromises()).toEqual([]);
  expect(plan.promises()).toHaveLength(1);
});

test('the todo schema takes evidence as a list of ids or one id', () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
  const def = chatToolDefs().find((t) => t.function.name === 'todo')!;
  expect(toolArgsError('todo', def.function.parameters, { action: 'complete', id: 't1', evidence: ['call_1'] })).toBeNull();
  expect(toolArgsError('todo', def.function.parameters, { action: 'complete', id: 't1', evidence: 'call_1' })).toBeNull();
  expect(toolArgsError('todo', def.function.parameters, { action: 'set', todos: [{ text: 'a', source: '<no source>', status: 'done', evidence: ['call_1'] }] })).toBeNull();
});
