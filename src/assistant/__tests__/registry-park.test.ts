// A session the chat has left is put away in one order: what waits in its inbox lands,
// it is saved, and only then is its lock released — another process that takes the
// session reads a file that has the result — and it is closed; the chat is told last
// (sessions-journal-spec.md (a host makes its conversations through one registry)).
import { expect, test } from 'bun:test';
import { Conversation } from '../conversation.ts';
import { ConversationRegistry, type RegistryInit } from '../registry.ts';

// A mock conversation that answers the quiescent clause with REAL code: the
// `hasWorkingChildren` getter walks the mock's own `jobs` and `children`, so a shell or a
// child below is seen by the same logic the live conversation runs — never a literal
// answering the question it is meant to pin.
const withTree = (c: Record<string, unknown>): Conversation => {
  const get = Object.getOwnPropertyDescriptor(Conversation.prototype, 'hasWorkingChildren')?.get;
  if (!get) throw new Error('withTree: no hasWorkingChildren getter on Conversation');
  Object.defineProperty(c, 'hasWorkingChildren', { get });
  return c as unknown as Conversation;
};

test('park lands the inbox, saves, releases the lock, closes, then tells the chat', () => {
  const calls: string[] = [];
  const registry = new ConversationRegistry({ canAsk: false, notify: () => calls.push('notify') } as unknown as RegistryInit);
  const c = withTree({
    closed: false,
    busy: false, children: new Set(), jobs: new Map(), confirm: null, question: null, queue: [], configAsk: null,
    inboxWantsTurn: () => false,
    takeInbox: (mode?: string) => calls.push(`takeInbox:${mode}`),
    save: (opts?: { silent?: boolean }) => calls.push(`save:${opts?.silent ? 'silent' : 'loud'}`),
    releaseLock: () => calls.push('releaseLock'),
    close: (reason: string) => calls.push(`close:${reason}`),
  });
  registry.park(c);
  expect(calls).toEqual(['takeInbox:rows', 'save:silent', 'releaseLock', 'close:park', 'notify']);
});

test('park refuses a conversation that still has work', () => {
  const calls: string[] = [];
  const registry = new ConversationRegistry({ canAsk: false, notify: () => calls.push('notify') } as unknown as RegistryInit);
  const c = withTree({
    closed: false,
    busy: true, children: new Set(), jobs: new Map(), confirm: null, question: null, queue: [], configAsk: null,
    inboxWantsTurn: () => false,
    takeInbox: (mode?: string) => calls.push(`takeInbox:${mode}`),
    save: (opts?: { silent?: boolean }) => calls.push(`save:${opts?.silent ? 'silent' : 'loud'}`),
    releaseLock: () => calls.push('releaseLock'),
    close: (reason: string) => calls.push(`close:${reason}`),
  });
  expect(() => registry.park(c)).toThrow('registry.park: the conversation still has work of its own');
  // Nothing saved, nothing released, nobody told.
  expect(calls).toEqual([]);
});

test('park refuses a conversation whose background shell still runs', () => {
  const calls: string[] = [];
  const registry = new ConversationRegistry({ canAsk: false, notify: () => calls.push('notify') } as unknown as RegistryInit);
  // The REAL getter walks this mock's `jobs` map below — the shell claim stands on the
  // conversation logic, not on a literal answering the clause.
  const c = withTree({
    closed: false,
    busy: false, children: new Set(), jobs: new Map([['sh-1', {}]]), confirm: null, question: null, queue: [], configAsk: null,
    inboxWantsTurn: () => false,
    save: () => calls.push('save'),
    releaseLock: () => calls.push('releaseLock'),
    close: (reason: string) => calls.push(`close:${reason}`),
  });
  expect(() => registry.park(c)).toThrow('registry.park: the conversation still has work of its own');
  expect(calls).toEqual([]);
});

// A landing that would wake the conversation is work of its own: the park would land
// it as rows and close the session, so the turn its inbox starts would never run.
test('park refuses a conversation whose inbox would start a turn', () => {
  const calls: string[] = [];
  const registry = new ConversationRegistry({ canAsk: false, notify: () => calls.push('notify') } as unknown as RegistryInit);
  const c = withTree({
    closed: false,
    busy: false, children: new Set(), jobs: new Map(), confirm: null, question: null, queue: [], configAsk: null,
    inboxWantsTurn: () => true,
    takeInbox: (mode?: string) => calls.push(`takeInbox:${mode}`),
    save: (opts?: { silent?: boolean }) => calls.push(`save:${opts?.silent ? 'silent' : 'loud'}`),
    releaseLock: () => calls.push('releaseLock'),
    close: (reason: string) => calls.push(`close:${reason}`),
  });
  expect(() => registry.park(c)).toThrow('registry.park: the conversation still has work of its own');
  expect(calls).toEqual([]);
});
