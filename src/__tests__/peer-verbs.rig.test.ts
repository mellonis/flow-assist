// The `peer` tool's verbs — `list` and `tell` (plan Task 1, "The peer tool — list and
// tell"): the model names the project's sessions as the picker does, sends one a message,
// and every refusal answers in the pinned words. A message reaches the delivery seam
// (`sendToPeer`), which lands it in the target as an honest row (its landing is pinned in
// peer-delivery.rig.test.ts); a seam throw surfaces as `tell`'s answer text — never as
// the tool's own error.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';
import {
  SESSION_VERSION, lockPath, makeLockToken, newSessionId, saveSession,
  type Session,
} from '../assistant/sessions.ts';

afterEach(() => closeRigs());

// A saved session of the rig's own sessions directory (never the person's files).
const saved = (rig: Rig, over: { answeredAt?: string; title?: string; closed?: boolean } = {}): Session => {
  const s: Session = {
    version: SESSION_VERSION, id: newSessionId(), title: '', createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z',
    messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'A.' }],
    api: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'A.' }],
    summary: '', plan: [], usage: { promptTokens: 1, completionTokens: 1 }, prompts: ['q'], draft: '', ...over,
  };
  saveSession(rig.sessionsDir!, s);
  return s;
};

// A session another process holds: its lock beside the file carries a foreign token and a
// live pid, exactly what makes `lockState` read `held`.
const heldSession = (rig: Rig, over: { title?: string } = {}): Session => {
  const s = saved(rig, over);
  fs.writeFileSync(lockPath(rig.sessionsDir!, s.id), JSON.stringify({ pid: process.pid, host: os.hostname(), token: makeLockToken() }));
  return s;
};

const lastCall = (rig: Rig) => rig.journal().filter((e) => e.t === 'call' && !e.task && e.name === 'peer').at(-1);
const toolSaid = (rig: Rig): string => String(lastCall(rig)?.result ?? '');

// One `peer` call as the only thing the model does in its turn.
function scriptOp(model: ScriptedModel, op: string, over: Record<string, unknown> = {}): void {
  model.script([{ tool: 'peer', args: { op, ...over } }], [{ text: 'ok' }]);
}

const listReply = async (rig: Rig, model: ScriptedModel): Promise<string> => {
  scriptOp(model, 'list');
  await rig.conv.send('what else runs?');
  return toolSaid(rig);
};

// (a) `op: 'list'` — one line per session (`title · state`), the caller itself left out.
test('op list: one line per session with title and state, without the caller', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  saved(rig, { title: 'X' });
  saved(rig, { title: 'New Answer', answeredAt: '2026-12-08T11:00:00.000Z' });
  heldSession(rig, { title: 'Hold Me' });
  const me = saved(rig, { title: 'do not list me' });
  rig.open(me.id);
  const said = await listReply(rig, model);
  expect(said.split('\n').sort()).toEqual(['Hold Me · held', 'New Answer · done', 'X · idle']);
});

// (b) `op: 'tell'` to a name nothing answers to: the listing, whose lines can name one.
test('op tell: an unknown target answers the listing', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  saved(rig, { title: 'X' });
  const me = saved(rig, { title: 'me' });
  rig.open(me.id);
  const listing = await listReply(rig, model);
  scriptOp(model, 'tell', { target: 'no such peer', text: 'hello' });
  await rig.conv.send('tell it something');
  expect(toolSaid(rig)).toBe(listing);
});

// (c) Resolution: an exact title wins over a longer one that begins it, `X (fork)` names
// the fork, and a partial that fits both is ambiguous — the listing, never a silent pick.
// The routing is read on the conversation's own counter: the resolved title is its key.
test('op tell: exact first, then unambiguous; a partial that fits both is the listing', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  saved(rig, { title: 'X' });
  saved(rig, { title: 'X (fork)' });
  const me = saved(rig, { title: 'me' });
  rig.open(me.id);
  const listing = await listReply(rig, model);
  model.script(
    [{ tool: 'peer', args: { op: 'tell', target: 'X', text: 'ping' } }],
    [{ tool: 'peer', args: { op: 'tell', target: 'X (fork)', text: 'ping' } }],
    [{ tool: 'peer', args: { op: 'tell', target: 'X (', text: 'which one?' } }],
    [{ text: 'ok' }],
  );
  await rig.conv.send('talk to them');
  // The partial fits both — the listing, not a silent pick. Its states have moved on
  // since the first listing: what the two sends landed made both sessions `done` (an
  // answer nobody read), and the listing says so — the names are the same listing's.
  const named = (s: string): string[] => s.split('\n').sort().map((l) => l.split(' · ')[0]!);
  expect(named(toolSaid(rig))).toEqual(named(listing));
  expect(toolSaid(rig)).toContain(' · done');
  expect(rig.conv.peerSendCount('X')).toBe(1); // exact `X` travelled to X …
  expect(rig.conv.peerSendCount('X (fork)')).toBe(1); // … and `X (fork)` to the fork
});

// (d) `tell` naming this very session: refused in its own words, and nothing is counted.
test('op tell: the caller itself is refused', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const me = saved(rig, { title: 'me' });
  rig.open(me.id);
  scriptOp(model, 'tell', { target: 'me', text: 'echo' });
  await rig.conv.send('talk to myself');
  expect(toolSaid(rig)).toBe('that is this very session — say it here');
});

// (e) The spin cap: `PEER_SEND_MAX` messages to one session in one turn; the ninth is
// refused in the pinned words. The next turn starts clean — and a send that reaches the
// seam answers the tool's own delivery line (`told «X»`), never thrown at the tool.
test('op tell: the ninth message in one turn is refused, the next turn starts clean', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  saved(rig, { title: 'X' });
  const me = saved(rig, { title: 'me' });
  rig.open(me.id);
  const sends = [...Array(9)].map(() => ({ tool: 'peer', args: { op: 'tell', target: 'X', text: 'ping' } }));
  model.script([...sends], [{ text: 'ok' }]);
  await rig.conv.send('talk to X');
  expect(toolSaid(rig)).toBe('«X» already has 8 messages from you this turn');
  expect(rig.conv.peerSendCount('X')).toBe(8); // the refused one went nowhere
  scriptOp(model, 'tell', { target: 'X', text: 'again' });
  await rig.conv.send('once more');
  expect(toolSaid(rig)).toBe('told «X»');
});

// (f) A HELD target (another process owns its lock) takes no message — and its session
// file's bytes are never touched.
test('op tell: a held target is refused and its file is untouched', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const held = heldSession(rig, { title: 'Hold Me' });
  const me = saved(rig, { title: 'me' });
  rig.open(me.id);
  const file = `${rig.sessionsDir}/${held.id}.json`;
  const bytes = fs.readFileSync(file);
  scriptOp(model, 'tell', { target: 'Hold Me', text: 'anyone there?' });
  await rig.conv.send('talk to it');
  expect(toolSaid(rig)).toBe('«Hold Me» is held by another process — it takes no messages now');
  expect(fs.readFileSync(file).equals(bytes)).toBe(true);
  expect(rig.conv.peerSendCount('Hold Me')).toBe(0); // refused before anything is sent
});

// (g) An ENDED target (left with `/clear` — its row carries the closed mark) is refused
// in words — the `receive` family's precedent — counted as no send, its file's bytes
// never touched (mirror (f)), its listing line `X · closed`. With both follow-up gates
// on it still runs nothing: the refusal is pre-seam.
test('op tell: an ended target is refused in words, its file untouched, its listing closed', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: true, peerFollowUp: true } });
  const ended = saved(rig, { title: 'Ended', closed: true });
  const me = saved(rig, { title: 'me' });
  rig.open(me.id);
  expect(rig.conv.peerControl().list()).toContain('Ended · closed');
  const file = `${rig.sessionsDir}/${ended.id}.json`;
  const bytes = fs.readFileSync(file);
  scriptOp(model, 'tell', { target: 'Ended', text: 'anyone there?' });
  await rig.conv.send('talk to it');
  expect(toolSaid(rig)).toBe('«Ended» is closed — it takes no more messages');
  expect(fs.readFileSync(file).equals(bytes)).toBe(true);
  expect(rig.conv.peerSendCount('Ended')).toBe(0); // pre-seam, like the held refusal
  expect(model.requests.length).toBe(2); // the tell's own turn (call + answer round), no follow-up of its own
});
