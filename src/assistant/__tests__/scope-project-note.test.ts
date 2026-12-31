// A scope whose `drop` names `agents-md` leaves the project's instructions out of the prompt,
// so the note that tells the person the model reads them is not pushed for that run — on a
// fresh start, on a directory change and on a child started under the scope alike.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { Conversation } from '../conversation.ts';
import { BARE_SCOPE, GLOBAL_SCOPE, type ResolvedScope } from '../scope-resolve.ts';
import { fakeDeps } from './conversation-deps.ts';

const PROJECT_NOTE = /Project instructions:/;
const notes = (c: Conversation): string[] =>
  (c.messages as Array<{ role?: string; content?: unknown }>).filter((m) => m.role === 'note').map((m) => String(m.content ?? ''));

function world() {
  const deps = fakeDeps();
  const root = (deps.config().shell as { roots: string[] }).roots[0]!;
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'PROJECT WORDS\n');
  return { deps, root };
}

const scopeWith = (drop: ResolvedScope['drop']): ResolvedScope => ({ ...GLOBAL_SCOPE, name: 'drop-test', drop });

test('a conversation whose scope drops agents-md says no project-instructions note when its directory is read', () => {
  const w = world();
  const c = new Conversation(w.deps, { kind: 'session', policy: { kind: 'ask' } });
  c.scope = scopeWith(['agents-md']);
  c.shell.setCwd(w.root);
  c.refreshProject();
  expect(notes(c).filter((n) => PROJECT_NOTE.test(n))).toEqual([]);
});

test('a child started under a scope that drops agents-md pushes no note, though its project has AGENTS.md', () => {
  const w = world();
  const parent = Conversation.fresh(w.deps, { kind: 'session', policy: { kind: 'ask' } });
  const started = parent.startChild({
    kind: 'subagent', label: 'scoped', prompt: 'do it', by: 'model',
    scope: { ...BARE_SCOPE, name: 'bare-ish' },
  }, 'j-note');
  if ('refused' in started) throw new Error(started.refused);
  started.child.shell.setCwd(w.root);
  started.child.refreshProject();
  expect(notes(started.child).filter((n) => PROJECT_NOTE.test(n))).toEqual([]);
  started.child.close('exit');
});

test('a scope that keeps agents-md still says the note, as before', () => {
  const w = world();
  const c = new Conversation(w.deps, { kind: 'session', policy: { kind: 'ask' } });
  c.scope = { ...GLOBAL_SCOPE, name: 'keeps' };
  c.shell.setCwd(w.root);
  c.refreshProject();
  expect(notes(c).filter((n) => PROJECT_NOTE.test(n))).toHaveLength(1);
});
