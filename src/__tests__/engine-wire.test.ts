// The screen reaches the brain for the engine state and never for the live objects the
// brain still edits: the queue is the brain's (its holds and exits are verbs), and the
// plan, the history and the shell's directory ride the pushed read side. This is the
// source-level pin — a behaviour pin would need a live Conversation the screen must not
// hold — plus the wire's own vocabulary against the host's plan statuses.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { TODO_STATUSES } from '../assistant/plan.ts';

const source = readFileSync(new URL('../plugins/assistant.ts', import.meta.url), 'utf8');

test("the screen's queue, plan, history and cwd never reach a live Conversation", () => {
  // `conv.` and `convRef.current!.` alike: a value the screen draws comes from the read
  // side or a verb, never from the object this process may not hold.
  const live = /\bconv(?:Ref\.current!?)?\.(queue\b|queueWait\(|inTurn\b|takeBackLast\(|restoreQueue\(|prompts\b|plan\b)/;
  expect({ found: live.exec(source)?.[0] }).toEqual({ found: undefined });
  // The queue, the plan, the history and the shell's directory ride the pushed snapshot:
  // the screen makes no engine round trip at all. A read re-added here would be caught by
  // this count before it could become a per-movement call.
  expect(source.match(/client\.engine\(/g)?.length ?? 0).toBe(0);
});

test("the screen's lifecycle is the client's: it saves, closes, forks and names by verb", () => {
  // No lifecycle write reaches a live conversation: the save, the close, the fork and the
  // title are the brain's verbs (the screen's handle on them is its target — the drop
  // rule, `src/runtime/chat-target.ts`), and the chat's carry rides `newSession`.
  // Members of the live object that no handle has — the save, the fork source, the title
  // write — may not appear on ANY object (a handle has none).
  const live = /\.(save\(|forkOf\()|\.title\s*=/;
  expect({ found: live.exec(source)?.[0] }).toEqual({ found: undefined });
  // The close is no exception, on a name that stands for the live tree: `conv.close(`,
  // `live.close(` and `conversation.close(` are banned outright (a live conversation's own
  // close takes its own close reason). What the handle HAS is pinned by the HANDLE's
  // spelling below — `prev.close('clear')` / `target().close('clear')`, where `prev`/
  // `target()` are ChatTargets — so the regex proves: no lifecycle write on a non-handle,
  // and no close of any kind on a live name.
  const liveClose = /\b(?:conv|live|conversation)\.close\(/;
  expect({ found: liveClose.exec(source)?.[0] }).toEqual({ found: undefined });
  expect(source).toContain('target().rename(text)');
  expect(source).toMatch(/target\(\)\.newSession\(carry\)|prev\.newSession\(carry\)/);
  // The close is the brain's bookkeeping (`'clear'` — the wire's kind, not a live
  // conversation's own close reason), spelled on the handle.
  expect(source).toMatch(/prev\.close\('clear'\)|target\(\)\.close\('clear'\)/);
});

test("the wire's plan item is the host plan's own — its keys and its statuses, in one order", () => {
  const document = JSON.parse(readFileSync(new URL('../../packages/wire/schema.json', import.meta.url), 'utf8')) as {
    $defs: { TodoItem: { properties: Record<string, unknown> & { status: { enum: string[] } } } };
  };
  // The same keys, so neither side grows one the other cannot read, and the same three
  // statuses in the same order, so a saved plan and a pushed plan agree.
  expect(Object.keys(document.$defs.TodoItem.properties).sort()).toEqual(['id', 'status', 'text']);
  expect(document.$defs.TodoItem.properties.status.enum).toEqual([...TODO_STATUSES]);
});
