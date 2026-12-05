// The agent file's reaction rules: a rule may narrow the mode, never widen it, never
// answer the settings guard, and never be scoped to an argument. Each test is a path a
// rule could take from the file to a permission granted.
import { expect, test } from 'bun:test';
import { ReactionPolicy, parseOnAsk, type OnAsk } from '../agent-rules.ts';
import { parseAgentFile } from '../agent-file.ts';
import { askPerson } from '../confirm-policy.ts';
import { Conversation } from '../conversation.ts';
import type { ConfigChange } from '../../config/load.ts';
import { fakeDeps } from './conversation-deps.ts';

const policy = (...rules: OnAsk[]) => new ReactionPolicy(rules);
const conversation = () => {
  const deps = fakeDeps();
  const c = new Conversation(deps);
  const journalId = c.journal({ t: 'row', role: 'user', text: 'do the work' }, { person: true });
  return { c, deps, journalId };
};

test('a rule may decline what the mode would allow', async () => {
  const { c, journalId } = conversation();
  c.setAutoMode('all', false);
  c.reaction = policy({ match: { tool: 'notes_write' }, do: 'decline' });
  // `all` answers this write; the file's rule takes it back.
  const answer = await askPerson(c, journalId)('notes_write', '{}');
  expect(answer).toBe(false);
  // A decline is no pause: the person was never asked.
  expect(c.confirm).toBeNull();
});

test('a rule may not accept what the mode forbids (the attempt is logged and ignored)', async () => {
  const { c, deps, journalId } = conversation();
  c.setAutoMode('all', false);
  c.reaction = policy({ match: { tool: 'run_command' }, do: 'accept' });
  // `all` never answers the host's own run_command without `shell.autoRun`: the rule may
  // not give what the mode withholds. The call parks as it always does.
  const first = askPerson(c, journalId)('run_command', JSON.stringify({ command: 'echo x' }), { hostShell: true });
  expect(c.confirm).not.toBeNull();
  c.answerConfirm(false);
  expect(await first).toBe(false);
  expect(deps.log.filter((l) => l.includes('ignored'))).toHaveLength(1);

  // The same widening attempt is not said twice.
  const second = askPerson(c, journalId)('run_command', JSON.stringify({ command: 'echo x' }), { hostShell: true });
  c.answerConfirm(false);
  expect(await second).toBe(false);
  expect(deps.log.filter((l) => l.includes('ignored'))).toHaveLength(1);

  // A mode that DOES permit the call is the rule's to answer.
  const allowed = conversation();
  (allowed.deps.config() as { shell: Record<string, unknown> }).shell.autoRun = true;
  allowed.c.setAutoMode('all', false);
  allowed.c.reaction = policy({ match: { tool: 'run_command' }, do: 'accept' });
  const accepted = await askPerson(allowed.c, allowed.journalId)('run_command', JSON.stringify({ command: 'echo x' }), { hostShell: true });
  expect(accepted).toBe(true);
  expect(allowed.c.confirm).toBeNull();
});

test('the settings question is never answered by a rule', async () => {
  let applied = 0;
  let declined = 0;
  const change = {
    file: 'config.local.json', path: '/tmp/config.local.json', keys: ['shell.autoRun'],
    lines: ['shell.autoRun: (unset) → true'], hash: 'h', mtimeMs: 1, size: 2,
    content: { shell: { autoRun: true } }, raw: '{}',
  } as ConfigChange;
  const deps = fakeDeps({
    services: () => ({
      configChanges: {
        check: () => [change],
        apply: () => { applied++; return { applied: ['shell.autoRun'], restart: [] }; },
        decline: () => { declined++; return null; },
      },
    }),
  });
  const c = new Conversation(deps);
  // The broadest decline a file can write: it still has no say on the guard.
  c.reaction = policy({ match: {}, do: 'decline' });
  const run = c.askConfigChanges();
  expect(c.confirm).toMatchObject({ name: 'config' });
  expect(applied).toBe(0);
  c.answerConfirm(false);
  await run;
  expect(applied).toBe(0);
  expect(declined).toBe(1);
  // The kind is refused by the rule engine itself, too: a settings ask has no rule.
  expect(c.reaction.ruleFor({ tool: 'config', kind: 'settings', text: '' })).toBeNull();

  // The same rule DOES answer a question — the guard is the exemption, not a dead policy.
  const asked = new Conversation(fakeDeps());
  asked.reaction = policy({ match: {}, do: { answer: 'yes, apply it' } });
  const answer = asked.askUser([{ question: 'apply it?', options: [] }], 'model');
  expect(asked.question).toBeNull();
  expect((await answer).answers[0]).toMatchObject({ other: 'yes, apply it' });
});

test("a rule never answers the person's own question", async () => {
  const c = new Conversation(fakeDeps());
  c.reaction = policy({ match: { kind: 'question' }, do: { answer: 'main' } });
  const questions = [{ question: 'Which branch should the tidy use?', options: [{ label: 'main' }, { label: 'dev' }] }];
  // The person's door (the TUI's own `/subagent` prompt asks through it) skips the policy:
  // the file's words never stand where the person speaks. The ask waits.
  const byPerson = c.askUser(questions, 'person');
  expect(c.question).not.toBeNull();
  c.answerQuestion({ ...c.question!.state, done: true, cancelled: true }, { record: false });
  const answered = await byPerson;
  expect(answered.rule).toBeUndefined();
  expect(answered.cancelled).toBe(true);
  expect(answered.answers[0]?.other).toBeUndefined();

  // The model's door consults the rule as before, in the run's own voice.
  const byModel = await c.askUser(questions, 'model');
  expect(byModel).toMatchObject({ done: true, rule: true });
  expect(byModel.answers[0]?.other).toBe('main');
});

test('an inert rule does not block a later rule', async () => {
  const { c, journalId } = conversation();
  c.setAutoMode('all', false);
  // An `answer` scoped to a y/n cannot act on one; the decline after it is the first rule
  // that does, and it wins. A non-acting match is inert, never a blocker.
  c.reaction = policy(
    { match: { tool: 'notes_write' }, do: { answer: 'merge' } },
    { match: { tool: 'notes_write' }, do: 'decline' },
  );
  expect(await askPerson(c, journalId)('notes_write', '{}')).toBe(false);
  expect(c.confirm).toBeNull();
});

test("a rule's answer passes the redaction choke point", async () => {
  const token = 'rule-answer-secret-123456';
  const { buildSecretSet, setActiveSecrets } = await import('../secrets.ts');
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    const c = new Conversation(fakeDeps());
    c.reaction = policy({ match: { kind: 'question' }, do: { answer: `use ${token}` } });
    const done = await c.askUser([{ question: 'Which token?', options: [] }], 'model');
    expect(done.answers[0]?.other).toBe('use ‹secret WIKI_TOKEN›');
  } finally {
    setActiveSecrets(null);
  }
});

test('a rule pattern never touches an argument', async () => {
  // The tool's NAME is what a pattern reads: a decline by name takes back the mode's yes.
  const named = conversation();
  named.c.setAutoMode('all', false);
  named.c.reaction = policy({ match: { pattern: '^notes_write$' }, do: 'decline' });
  expect(await askPerson(named.c, named.journalId)('notes_write', JSON.stringify({ path: 'deploy' }))).toBe(false);
  expect(named.c.confirm).toBeNull();

  // The argument says `deploy`; the tool's name does not. A rule scoped to a write flag's
  // argv does not exist, so this pattern matches nothing and the mode's yes stands.
  const arg = conversation();
  arg.c.setAutoMode('all', false);
  arg.c.reaction = policy({ match: { pattern: 'deploy' }, do: 'decline' });
  expect(await askPerson(arg.c, arg.journalId)('notes_write', JSON.stringify({ path: 'deploy' }))).toBe(true);
  expect(arg.c.confirm).toBeNull();

  // And a file cannot spell an argument scope at all: the reader refuses the key by name.
  const parsed = parseOnAsk(JSON.stringify([{ match: { tool: 'notes_write', argv: 'deploy' }, do: 'decline' }]));
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) expect(parsed.errors.join('\n')).toContain('argv');
});

// ── the header: `on-ask` is a JSON list, and a bad rule refuses the file by name and line ──

const file = '/x/agents/rules.md';
const errorsOf = (value: string) => {
  const r = parseAgentFile(file, `---\ndescription: d\non-ask: ${value}\n---\nbody`);
  if (r.ok) throw new Error('parsed');
  return r.errors;
};

test('a valid on-ask header parses to the file\'s rules', () => {
  const r = parseAgentFile(file, '---\ndescription: d\non-ask: [{"match":{"kind":"question"},"do":{"answer":"main"}}]\n---\nbody');
  expect(r.ok && r.agent.onAsk).toEqual([{ match: { kind: 'question' }, do: { answer: 'main' } }]);
  const omitted = parseAgentFile(file, '---\ndescription: d\n---\nbody');
  expect(omitted.ok && omitted.agent.onAsk).toEqual([]);
});

test('an unknown rule key refuses the file by name and line', () => {
  expect(errorsOf('[{"match":{"tool":"x","argv":"deploy"},"do":"decline"}]')).toEqual([
    { path: file, line: 3, message: expect.stringContaining('argv') },
  ]);
  expect(errorsOf('[{"match":{"tool":"x"},"do":"decline","extra":true}]')[0]).toMatchObject({ path: file, line: 3, message: expect.stringContaining('extra') });
});

test('a settings rule does not exist and refuses the file', () => {
  expect(errorsOf('[{"match":{"kind":"settings"},"do":"decline"}]')[0]).toMatchObject({
    path: file, line: 3, message: expect.stringContaining('a settings rule does not exist'),
  });
});

test('an accept on a question or an answer on a y/n refuses the file', () => {
  expect(errorsOf('[{"match":{"kind":"question"},"do":"accept"}]')[0]!.message).toContain('accept applies to a y/n');
  expect(errorsOf('[{"match":{"kind":"y/n"},"do":{"answer":"x"}}]')[0]!.message).toContain('an answer applies to a question');
});

test('a malformed on-ask value refuses the file by name and line', () => {
  expect(errorsOf('not-json')[0]).toMatchObject({ path: file, line: 3, message: expect.stringContaining('not JSON') });
  expect(errorsOf('[{"match":{},"do":"maybe"}]')[0]).toMatchObject({ path: file, line: 3, message: expect.stringContaining('on-ask') });
  expect(errorsOf('[{"match":{"pattern":"["},"do":"decline"}]')[0]!.message).toContain('not a regular expression');
});
