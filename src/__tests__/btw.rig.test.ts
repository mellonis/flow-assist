// The `/btw` aside on a conversation (conversationRig + ScriptedModel): the ask lands a
// `btw`/`btw-answer` row pair and touches neither the model's history (`api`) nor the
// history the next request replays (`sentHistory()`); one `btw` event per completed ask
// reaches the journal and `/export`, the answer secret-redacted before it is stored.
// What the one request cost goes to the block's `tokens` and the journal alone.
import { afterEach, expect, test } from 'bun:test';
import { btwCutMark, btwCutHolds, btwMode, btwWrap, type BtwCut } from '../assistant/btw';
import { keepSpoke } from '../assistant/conversation-session';
import { exportMarkdown, rowOf, type JournalEvent } from '../assistant/journal';
import { buildSecretSet, setActiveSecrets } from '../assistant/secrets';
import { resetSessionConfig, setConfigValue } from '../config/load';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';
import { BTW_GONE_NOTE, BTW_UNFINISHED_NOTE } from '../plugins/assistant';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); setActiveSecrets(null); resetSessionConfig(); });

// The aside's rows, by the id `askBtw` answers with.
const questionRow = (rig: Rig, btwId: string) =>
  rig.conv.messages.find((m) => m.role === 'btw' && m.btwId === btwId) as Record<string, unknown> | undefined;
const answerRow = (rig: Rig, btwId: string) =>
  rig.conv.messages.find((m) => m.role === 'btw-answer' && m.btwId === btwId) as Record<string, unknown> | undefined;
// The journal event of a completed ask, the last one by default.
const btwEvent = (rig: Rig, times = 1): Record<string, unknown> | undefined =>
  rig.journal().filter((e) => e.t === 'btw').at(-times) as Record<string, unknown> | undefined;

// Ask, and wait for the answer row to arrive (its `duration` — or its `error`).
function asked(rig: Rig, question: string) {
  const { btwId } = rig.conv.askBtw(question);
  return { btwId, done: () => { const a = answerRow(rig, btwId); return !!a && (typeof a.duration === 'number' || typeof a.error === 'string'); } };
}

test('aside lands rows and does not touch api', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The fixture races in step two.' }], [{ text: 'Because the fixture races.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const apiBefore = JSON.stringify(rig.conv.api);
  const ask = asked(rig, 'why?');
  await rig.until(ask.done);

  const pair = rig.conv.messages.filter((m) => m.role === 'btw' || m.role === 'btw-answer');
  expect(pair.map((m) => m.role)).toEqual(['btw', 'btw-answer']);
  expect(pair[0]).toMatchObject({ role: 'btw', content: 'why?', btwId: ask.btwId });
  expect(pair[1]).toMatchObject({ role: 'btw-answer', content: 'Because the fixture races.', btwId: ask.btwId });
  expect(typeof pair[1]!.duration).toBe('number');
  // The model's history is byte-identical — the exchange lives on the screen alone.
  expect(JSON.stringify(rig.conv.api)).toBe(apiBefore);
});

test('aside leaves sentHistory byte-identical, and asks over what it saw', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The fixture races in step two.' }], [{ text: 'Because it does.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const history = rig.conv.sentHistory().map(({ role, content }) => ({ role, content }));
  const before = JSON.stringify(rig.conv.sentHistory());
  const ask = asked(rig, 'why?');
  await rig.until(ask.done);

  expect(JSON.stringify(rig.conv.sentHistory())).toBe(before);
  // The request went out over exactly what the next request would replay, with the
  // wrapped question last.
  const sent = rig.sent(-1);
  expect(sent.at(-1)).toMatchObject({ role: 'user', content: btwWrap('why?') });
  expect(sent.slice(0, -1).map(({ role, content }) => ({ role, content }))).toEqual(history);
});

test('the question row records the cut at ask time', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The fixture races.' }], [{ text: 'Because it does.' }], [{ text: 'It still does.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const api = rig.conv.api;
  const cut: BtwCut = { api: api.length, mark: btwCutMark(api, api.length) };
  const ask = asked(rig, 'why?');
  await rig.until(ask.done);

  expect(questionRow(rig, ask.btwId)).toMatchObject({ role: 'btw', content: 'why?', cut });
  expect(typeof questionRow(rig, ask.btwId)!.askedAt).toBe('number');
  // The point is still where it stood — a fresh turn appends after it.
  await rig.conv.send('and now?');
  expect(btwCutHolds(rig.conv.api, cut)).toBe(true);
});

test('fork refuses a shifted cut', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'One.' }], [{ text: 'Two.' }],
    [{ text: 'Because the fixture races.' }], // the aside's answer
    [{ text: 'Three.' }], // a turn after the question — the cut stays where it stood
  );
  const rig = conversationRig(model);
  await rig.conv.send('first');
  await rig.conv.send('second');
  const ask = asked(rig, 'why does the fixture race?');
  await rig.until(ask.done);
  await rig.conv.send('third');
  const cut = questionRow(rig, ask.btwId)!.cut as BtwCut;
  expect(btwCutHolds(rig.conv.api, cut)).toBe(true);

  const live = rig.registry.live().length;
  // A front trim as `trimHistory` (sessions.ts) makes one — the oldest turn whole —
  // moves the point the cut was recorded at. The fork refuses: never a silently wrong
  // slice.
  rig.conv.api = rig.conv.api.slice(2);
  expect(btwCutHolds(rig.conv.api, cut)).toBe(false);
  expect(rig.conv.btwFork(ask.btwId)).toEqual({ ok: false, reason: 'gone' });
  // No branch is built — the registry gained no conversation.
  expect(rig.registry.live().length).toBe(live);
  // What the caller says at the refusal — word for word.
  expect(BTW_GONE_NOTE).toBe('the context this question was asked in is gone — /fork branches from here instead');
});

test('an unfinished aside is never forked', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why?'));
  // The answer is held before its first byte: the pair is on screen and the request
  // runs, but there is no answer yet.
  aside.script([{ hold: true }, { text: 'Because the fixture races.' }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'why?');
  const live = rig.registry.live().length;

  // Running: refused — an answer still coming would seed the branch an empty half.
  expect(rig.conv.btwFork(ask.btwId)).toEqual({ ok: false, reason: 'unfinished' });
  aside.release();
  await rig.until(ask.done);

  // A failed ask — the model sent a call and no answer at all — is refused the same
  // way (the empty-reply case, `the model sent no answer`).
  const failing = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('what time is it?'));
  failing.script([{ tool: 'datetime', args: {} }]);
  const bad = asked(rig, 'what time is it?');
  await rig.until(bad.done);
  expect(answerRow(rig, bad.btwId)).toMatchObject({ content: '', error: 'the model sent no answer' });
  expect(rig.conv.btwFork(bad.btwId)).toEqual({ ok: false, reason: 'unfinished' });

  // Neither refusal builds a branch.
  expect(rig.registry.live().length).toBe(live);
  // What the caller says at the refusal — word for word.
  expect(BTW_UNFINISHED_NOTE).toBe('only a finished aside can be forked — this one has no answer');
});

test('ui.btw defaults to chat and flips live', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'First.' }], [{ text: 'Second.' }]);
  const rig = conversationRig(model);
  expect(btwMode(rig.config)).toBe('chat');
  const first = asked(rig, 'why first?');
  await rig.until(first.done);
  expect(btwEvent(rig)).toMatchObject({ t: 'btw', q: 'why first?', mode: 'chat' });

  // Laid on the running app at once: not a key read at start.
  const set = setConfigValue(rig.config, 'ui.btw', 'dialog', { scope: 'session' });
  expect(set).toMatchObject({ ok: true, value: 'dialog', restart: false });
  expect(btwMode(rig.config)).toBe('dialog');
  // `dialog` mode presents the answer in a dialog (`btwDialog`) and enters no rows.
  const second = rig.conv.askBtw('why now?');
  await rig.until(() => rig.conv.btwDialog?.btwId === second.btwId);
  expect(answerRow(rig, second.btwId)).toBeUndefined();
  expect(btwEvent(rig)).toMatchObject({ t: 'btw', q: 'why now?', mode: 'dialog' });
  expect(btwEvent(rig, 2)).toMatchObject({ mode: 'chat' });
});

test('a dialog-mode aside forks from its dialog; one replaced is gone', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'First.' }], [{ text: 'One does.' }], [{ text: 'Two does.' }]);
  const rig = conversationRig(model);
  setConfigValue(rig.config, 'ui.btw', 'dialog', { scope: 'session' });
  await rig.conv.send('first');
  const first = rig.conv.askBtw('why one?');
  await rig.until(() => rig.conv.btwDialog?.btwId === first.btwId);
  expect(rig.conv.btwDialog).toMatchObject({ btwId: first.btwId, question: 'why one?', answer: 'One does.' });
  // No rows at all: the exchange's only screen is the dialog.
  expect(rig.conv.messages.filter((m) => m.role === 'btw' || m.role === 'btw-answer')).toEqual([]);

  // The next answer takes the dialog — one at a time.
  const second = rig.conv.askBtw('why two?');
  await rig.until(() => rig.conv.btwDialog?.btwId === second.btwId);
  expect(rig.conv.messages.filter((m) => m.role === 'btw' || m.role === 'btw-answer')).toEqual([]);

  // The open dialog's exchange forks: the branch carries the pair exactly as `chat`
  // mode's rows would, and the model's history ends at the question and its answer.
  const fork = rig.conv.btwFork(second.btwId);
  if (!fork.ok) throw new Error(`btwFork refused: ${fork.reason}`);
  const carried = fork.branch.messages.filter((m) => m.role === 'btw' || m.role === 'btw-answer');
  expect(carried.map((m) => [m.role, m.content])).toEqual([
    ['btw', 'why two?'],
    ['btw-answer', 'Two does.'],
  ]);
  expect(fork.branch.api.slice(-2).map((m) => [m.role, m.content])).toEqual([
    ['user', 'why two?'],
    ['assistant', 'Two does.'],
  ]);

  // The replaced dialog's exchange cannot be forked from — its state is gone, and the
  // map keeps only the open dialog's pair.
  expect(rig.conv.btwFork(first.btwId)).toEqual({ ok: false, reason: 'gone' });
  expect([...rig.conv.btwDialogRows.keys()]).toEqual([second.btwId]);
  // Closing the dialog puts its exchange away too.
  rig.conv.closeBtwDialog();
  expect(rig.conv.btwDialogRows.size).toBe(0);
  expect(rig.conv.btwFork(second.btwId)).toEqual({ ok: false, reason: 'gone' });
});

// The branch a fork builds, over a timeline where the source conversation works on
// after the ask: the pair stands at the place the question was asked, and nothing the
// main line did after it rides along. Both `ui.btw` modes make the same branch — the
// modes differ only in presentation.
async function forkAtAsk(mode: 'chat' | 'dialog') {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why one'));
  aside.script([{ text: 'Aside does.' }]);
  model.script([{ text: 'First.' }], [{ text: 'Second.' }]);
  const rig = conversationRig(model);
  if (mode === 'dialog') setConfigValue(rig.config, 'ui.btw', 'dialog', { scope: 'session' });
  await rig.conv.send('first');
  const pre = rig.conv.messages.map((m) => [m.role, String(m.content ?? '')]);
  const ask = rig.conv.askBtw('why one?');
  // The source conversation works on while the aside runs: its rows land after the ask.
  await rig.conv.send('second');
  await rig.until(mode === 'dialog'
    ? () => rig.conv.btwDialog?.btwId === ask.btwId
    : () => typeof answerRow(rig, ask.btwId)?.duration === 'number');
  const fork = rig.conv.btwFork(ask.btwId);
  if (!fork.ok) throw new Error(`btwFork refused: ${fork.reason}`);
  expect(fork.branch.messages.filter((m) => m.role !== 'note').map((m) => [m.role, String(m.content ?? '')])).toEqual([
    ...pre,
    ['btw', 'why one?'],
    ['btw-answer', 'Aside does.'],
  ]);
}

test('a fork cuts the branch at the ask — rows after the question stay behind', async () => {
  await forkAtAsk('chat');
  await forkAtAsk('dialog');
});

test('a dialog-mode failed aside opens on the failing words and is never forked', async () => {
  const model = new ScriptedModel();
  // A call and no text: the round answers with a tool call and the aside has no answer.
  model.script([{ tool: 'datetime', args: {} }]);
  const rig = conversationRig(model);
  setConfigValue(rig.config, 'ui.btw', 'dialog', { scope: 'session' });
  const ask = rig.conv.askBtw('what time is it?');
  await rig.until(() => rig.conv.btwDialog?.btwId === ask.btwId);
  // The failing thing's own words are all the answer there is: they open the dialog.
  expect(rig.conv.btwDialog).toMatchObject({ btwId: ask.btwId, question: 'what time is it?', answer: 'the model sent no answer' });
  // And a branch seeded with them would end on an empty assistant half — refused.
  expect(rig.conv.btwFork(ask.btwId)).toEqual({ ok: false, reason: 'unfinished' });
});

test('an empty reply fails with the model\'s own word', async () => {
  const model = new ScriptedModel();
  // A call, no text: the round answers with a tool call and the aside has no answer.
  model.script([{ tool: 'datetime', args: {} }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'what time is it?');
  await rig.until(ask.done);

  expect(answerRow(rig, ask.btwId)).toMatchObject({ role: 'btw-answer', content: '', error: 'the model sent no answer' });
  expect(btwEvent(rig)).toMatchObject({ t: 'btw', a: '', error: 'the model sent no answer' });
});

test('the aside journals and exports', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Because the fixture races.' }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'why does the fixture race?');
  await rig.until(ask.done);

  expect(rig.journal().at(-1)).toMatchObject({ t: 'btw', id: ask.btwId, q: 'why does the fixture race?', a: 'Because the fixture races.', mode: 'chat' });
  const md = exportMarkdown(rig.journal() as JournalEvent[], { title: 'the session', id: 'sess' });
  expect(md).toContain('btw');
  expect(md).toContain('why does the fixture race?');
  expect(md).toContain('Because the fixture races.');
});

test('the answer is redacted before it is shown', async () => {
  const token = '^ai-token-value-007';
  setActiveSecrets(buildSecretSet({}, { AI_TOKEN: token }));
  const model = new ScriptedModel();
  model.script([{ text: `The token is ${token}.` }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'what is the token?');
  await rig.until(ask.done);

  expect(answerRow(rig, ask.btwId)).toMatchObject({ content: 'The token is ‹secret AI_TOKEN›.' });
  expect(btwEvent(rig)).toMatchObject({ a: 'The token is ‹secret AI_TOKEN›.' });
});

test('what the aside cost is its own: the row and the journal, never the turn', async () => {
  const model = new ScriptedModel();
  model.usage = { prompt_tokens: 412, completion_tokens: 19 };
  model.script([{ text: 'Because the fixture races.' }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'why?');
  await rig.until(ask.done);

  expect(answerRow(rig, ask.btwId)).toMatchObject({ tokens: 431 });
  expect(btwEvent(rig)).toMatchObject({ tokens: 431 });
  // Never the turn's cost, never the session's totals.
  expect(rig.conv.turnTokens).toBe(0);
  expect(rig.conv.usage ?? null).toBeNull();
  // The provider reported no cache share and none is invented.
  expect('cachedTokens' in answerRow(rig, ask.btwId)!).toBe(false);
});

test('an aside-only session exports: the journal path and the no-journal path', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Because the fixture races.' }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'why does the fixture race?');
  await rig.until(ask.done);

  // `/export`'s gate opens on the exchange alone: the person did speak.
  expect(rig.conv.messages.some((m) => keepSpoke(m.role))).toBe(true);

  // The journal path: the `btw` line renders as the exchange.
  const md = exportMarkdown(rig.journal() as JournalEvent[], { title: 'the session', id: 'sess' });
  expect(md).toContain('why does the fixture race?');
  expect(md).toContain('Because the fixture races.');

  // The no-journal path — rows restored with no journal beside them (a state file
  // saved before its journal, or swept): the pair maps back to one exchange.
  const events = rig.conv.messages
    .map((m) => rowOf(m as Record<string, unknown>, rig.deps.viewRenderers()))
    .filter((e): e is JournalEvent => e !== null);
  const mdRows = exportMarkdown(events, { title: 'the session', id: 'sess', noJournal: true });
  expect((mdRows.match(/\*btw/g) ?? []).length).toBe(1);
  expect(mdRows).toContain('why does the fixture race?');
  expect(mdRows).toContain('Because the fixture races.');
});

test('a session where nothing was said still refuses /export', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model);
  // No rows at all — the gate stays shut and the command's refusal stands. A note is
  // furniture, not speech: it keeps the refusal too.
  expect(rig.conv.messages.some((m) => keepSpoke(m.role))).toBe(false);
  rig.conv.pushNote('kept');
  expect(rig.conv.messages.some((m) => keepSpoke(m.role))).toBe(false);
});

test('an aside-only session saves its state, and the rows survive a restore', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Because the fixture races.' }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'why does the fixture race?');
  await rig.until(ask.done);

  // The exchange is content like any other: the session is saved.
  rig.conv.save();
  expect(rig.stateFiles()).toHaveLength(1);
  const saved = rig.sessionFile(rig.conv.sessionId)!;
  expect(saved.messages.filter((m) => m.role === 'btw' || m.role === 'btw-answer').map((m) => m.role)).toEqual(['btw', 'btw-answer']);
  expect(saved.messages).toMatchObject([
    { role: 'btw', content: 'why does the fixture race?', btwId: ask.btwId },
    { role: 'btw-answer', content: 'Because the fixture races.', btwId: ask.btwId },
  ]);

  // And a restore round-trip keeps both rows as they were.
  const back = rig.open(saved.id);
  expect(back.messages).toMatchObject([
    { role: 'btw', content: 'why does the fixture race?', btwId: ask.btwId },
    { role: 'btw-answer', content: 'Because the fixture races.', btwId: ask.btwId },
  ]);
});

test('a session where nothing was said still saves nothing', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model);
  rig.conv.save();
  expect(rig.stateFiles()).toEqual([]);
  // A note is furniture, not speech: the gate stays shut for it too.
  rig.conv.pushNote('kept');
  rig.conv.save();
  expect(rig.stateFiles()).toEqual([]);
});

// ── the ask's limit and abort ─────────────────────────────────────────────────
// A hung provider must never leave `‡ btw` pulsing and a pair `live` for good: `close`
// interrupts a live ask, and an answer that never comes fails at the ask's limit
// (`BTW_TIMEOUT_MS`, the caller's shorter `askBtw` seam in a test). Either way the pair
// lands as the error and the journal line carries it. Esc stops turns only — an ask
// arms no stop keys (`canStop`).

test('close interrupts a hung ask: the error row lands and nothing stays live', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why?'));
  // Held for good: the model never answers.
  aside.script([{ hold: true }, { text: 'Never.' }]);
  const rig = conversationRig(model);
  const ask = asked(rig, 'why?');
  await rig.until(() => aside.requests.length > 0);
  expect(answerRow(rig, ask.btwId)).toMatchObject({ live: '…' });

  rig.conv.close('clear');
  // The pair never stays live: the error row lands where the live one stood, at once.
  expect(answerRow(rig, ask.btwId)).toMatchObject({ role: 'btw-answer', content: '', btwId: ask.btwId, error: 'the conversation ended before the answer came' });
  expect(answerRow(rig, ask.btwId)!.live).toBeUndefined();
  expect(rig.conv.btwPending).toBe(0);
  expect(btwEvent(rig)).toMatchObject({ t: 'btw', q: 'why?', a: '', error: 'the conversation ended before the answer came', mode: 'chat' });
});

test('close interrupts a hung dialog-mode ask: the dialog closes and its pair goes with it', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why?'));
  aside.script([{ hold: true }, { text: 'Never.' }]);
  const rig = conversationRig(model);
  setConfigValue(rig.config, 'ui.btw', 'dialog', { scope: 'session' });
  const { btwId } = rig.conv.askBtw('why?');
  await rig.until(() => aside.requests.length > 0);
  expect(rig.conv.btwDialogRows.get(btwId)?.answer).toMatchObject({ live: '…' });

  rig.conv.close('clear');
  // Dialog mode: no dialog opens on a conversation that closed — the exchange goes as a
  // closed dialog takes it — and nothing anywhere stays live.
  expect(rig.conv.btwDialog).toBeNull();
  expect(rig.conv.btwDialogRows.has(btwId)).toBe(false);
  expect(rig.conv.btwPending).toBe(0);
  expect(btwEvent(rig)).toMatchObject({ t: 'btw', q: 'why?', a: '', error: 'the conversation ended before the answer came', mode: 'dialog' });
});

test('an ask that never answers gives up at its limit and the spin stops', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why?'));
  aside.script([{ hold: true }, { text: 'Never.' }]);
  const rig = conversationRig(model);
  // The limit's seam: `askBtw`'s `timeoutMs`, a tiny one so the test waits no
  // `BTW_TIMEOUT_MS`.
  const { btwId } = rig.conv.askBtw('why?', { timeoutMs: 20 });
  expect(rig.conv.btwPending).toBe(1);
  await rig.until(() => typeof answerRow(rig, btwId)?.error === 'string');

  expect(answerRow(rig, btwId)).toMatchObject({ role: 'btw-answer', content: '', error: 'the aside timed out — no answer in <1s' });
  expect(answerRow(rig, btwId)!.live).toBeUndefined();
  // The `‡ btw` spin reads `btwPending`: with the ask over it is gone.
  expect(rig.conv.btwPending).toBe(0);
  expect(btwEvent(rig)).toMatchObject({ t: 'btw', q: 'why?', a: '', error: 'the aside timed out — no answer in <1s' });
});

test('a timed-out ask in dialog mode opens the dialog on the limit\'s own words', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why?'));
  aside.script([{ hold: true }, { text: 'Never.' }]);
  const rig = conversationRig(model);
  setConfigValue(rig.config, 'ui.btw', 'dialog', { scope: 'session' });
  const { btwId } = rig.conv.askBtw('why?', { timeoutMs: 20 });
  // A failed ask opens its dialog on the failing thing's own words — a timeout's are
  // the limit's.
  await rig.until(() => rig.conv.btwDialog?.btwId === btwId);
  expect(rig.conv.btwDialog).toMatchObject({ btwId, question: 'why?', answer: 'the aside timed out — no answer in <1s' });
  expect(rig.conv.btwPending).toBe(0);
  expect(btwEvent(rig)).toMatchObject({ mode: 'dialog', error: 'the aside timed out — no answer in <1s' });
});

test('an aside arms no stop keys: canStop stays the turn\'s', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why?'));
  aside.script([{ hold: true }, { text: 'Never.' }]);
  const rig = conversationRig(model);
  const { btwId } = rig.conv.askBtw('why?');
  await rig.until(() => aside.requests.length > 0);

  // Esc / Ctrl+C stop a TURN. An ask running alone is neither's business — it goes on
  // until it answers, gives up at its limit, or its conversation closes.
  expect(rig.conv.canStop()).toBe(false);
  expect(rig.conv.stop('')).toBe(false);
  expect(answerRow(rig, btwId)).toMatchObject({ live: '…' });
});
