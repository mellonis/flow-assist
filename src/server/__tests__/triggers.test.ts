// The person's trigger bindings: a rule in their own config names the pipelines an event
// starts, the rule name is a plain word so `config set triggers.<rule>.pipelines` reaches
// it, the model can never write the subtree, and pause/resume writes the binding's own
// `paused` flag through the writer `config set` uses.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { listTriggers } from '../../assistant/triggers.ts';
import { configMarks, configWarnings, getSchemaAtPath, hostStateDir, validateConfigWriteValue } from '../../config/load.ts';
import { hostConfigSchema, isDaemonKey, isLeashKey } from '../../config/schema.ts';
import { LocalBrainClient } from '../local.ts';

const brains: Brain[] = [];
beforeEach(() => {
  // The settings file a pause is written to: no test starts with one.
  fs.rmSync(path.join(hostStateDir(), 'config.local.json'), { force: true });
  fs.rmSync(path.join(hostStateDir(), 'config.json'), { force: true });
});
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the door the chat would drive it through.
function brainOn(extra: Record<string, unknown> = {}) {
  const rig = conversationRig(new ScriptedModel(), { extra });
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  return { rig, brain, client: new LocalBrainClient(brain) };
}

const bindings = (config: Record<string, unknown>): Record<string, { pipelines?: string[]; paused?: boolean; project?: string }> =>
  (config.triggers ?? {}) as Record<string, { pipelines?: string[]; paused?: boolean; project?: string }>;

test('a triggers entry round-trips through the schema and is read-only to the model', () => {
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: ['release-notes'], project: '/repo' } } }).success).toBe(true);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: ['release-notes'], paused: true } } }).success).toBe(true);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: [] } } }).success).toBe(true);
  // A value of the wrong shape is refused.
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: 'release-notes' } } }).success).toBe(false);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: [1] } } }).success).toBe(false);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: [], paused: 'yes' } } }).success).toBe(false);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: [], project: 3 } } }).success).toBe(false);
  // The model may never write it: unmarked, on the leash and a daemon root.
  for (const key of ['triggers', 'triggers.release-watcher', 'triggers.release-watcher.pipelines', 'triggers.release-watcher.paused', 'triggers.release-watcher.project']) {
    expect({ key, leash: isLeashKey(key) }).toEqual({ key, leash: true });
    expect({ key, daemon: isDaemonKey(key) }).toEqual({ key, daemon: true });
    expect({ key, marks: configMarks(hostConfigSchema, key) }).toEqual({ key, marks: { maySet: null, maySave: null, restart: false } });
  }
});

test('config_schema lists triggers read-only — the model sees the keys, never the values', async () => {
  const { assembleToolRegistry } = await import('../../loader/tools.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-triggers-schema-'));
  const local = path.join(dir, 'config.local.json');
  fs.writeFileSync(local, '{}');
  try {
    const reg = assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
    const out = String(await reg.exec('config_schema', { key: 'triggers' }, { configLocalPath: local }));
    const rows = out.split('\n').filter((l) => l.startsWith('- triggers'));
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatch(/^- triggers: object — unset/);
    expect(rows[0]).not.toContain('model may set');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config set triggers.release-watcher.pipelines reaches the rule key', () => {
  // The record's value type is what the dot path descends into: any rule name resolves.
  for (const rule of ['release-watcher', 'another-rule']) {
    expect(getSchemaAtPath(hostConfigSchema, `triggers.${rule}.pipelines`)).toBeTruthy();
    expect(getSchemaAtPath(hostConfigSchema, `triggers.${rule}.paused`)).toBeTruthy();
    expect(getSchemaAtPath(hostConfigSchema, `triggers.${rule}.project`)).toBeTruthy();
  }
  expect(validateConfigWriteValue(hostConfigSchema, 'triggers.release-watcher.pipelines', ['release-notes'])).toEqual({ ok: true, value: ['release-notes'] });
  expect(validateConfigWriteValue(hostConfigSchema, 'triggers.release-watcher.pipelines', [])).toEqual({ ok: true, value: [] });
  expect(validateConfigWriteValue(hostConfigSchema, 'triggers.release-watcher.paused', true)).toEqual({ ok: true, value: true });
  expect(validateConfigWriteValue(hostConfigSchema, 'triggers.release-watcher.project', '/repo')).toEqual({ ok: true, value: '/repo' });
  expect(validateConfigWriteValue(hostConfigSchema, 'triggers.release-watcher.pipelines', 'release-notes').ok).toBe(false);
  // A rule with a dot is two path segments, and the schema knows no key under the first.
  expect(validateConfigWriteValue(hostConfigSchema, 'triggers.a.b.pipelines', []).ok).toBe(false);
});

test('a rule with a dot is refused by the schema', () => {
  for (const rule of ['a.b', 'a/b']) {
    expect({ rule, ok: hostConfigSchema.safeParse({ triggers: { [rule]: { pipelines: ['p'] } } }).success }).toEqual({ rule, ok: false });
  }
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: ['p'] } } }).success).toBe(true);
});

test('a dotted rule is refused at the start gate in the record\'s own words', () => {
  const parsed = hostConfigSchema.safeParse({ triggers: { 'a.b': { pipelines: ['p'] } } });
  if (parsed.success) throw new Error('a dotted rule parsed');
  // The outer issue is the one `configWarnings` prints: the message is the record's, not
  // zod's "Invalid key in record".
  const outer = parsed.error.issues[0]!;
  expect(outer.code).toBe('invalid_key');
  expect(outer.message).toBe('a rule name is a plain word — no "." or "/" in it');
  expect(configWarnings({ triggers: { 'a.b': { pipelines: ['p'] } } })).toContain('config: triggers.a.b — a rule name is a plain word — no "." or "/" in it');
});

test('listTriggers reads the triggers subtree sorted by rule, tolerating a missing or malformed one', () => {
  expect(listTriggers({})).toEqual([]);
  expect(listTriggers({ triggers: 'not a record' })).toEqual([]);
  expect(listTriggers({ triggers: { a: 5, 'null-rule': null } })).toEqual([]);
  expect(listTriggers({ triggers: { b: { pipelines: [] }, a: {} } })).toEqual([
    { rule: 'a', pipelines: [], paused: false },
    { rule: 'b', pipelines: [], paused: false },
  ]);
  expect(listTriggers({ triggers: { zeta: { pipelines: ['z'], paused: true }, alpha: { pipelines: ['a'], project: '/repo' } } })).toEqual([
    { rule: 'alpha', pipelines: ['a'], paused: false, project: '/repo' },
    { rule: 'zeta', pipelines: ['z'], paused: true },
  ]);
  // A malformed pipelines list keeps its names and drops the rest; an empty project is none.
  expect(listTriggers({ triggers: { r: { pipelines: ['ok', 2], project: '' } } })).toEqual([{ rule: 'r', pipelines: ['ok'], paused: false }]);
  // A dotted rule is not a binding the config can hold: it is dropped.
  expect(listTriggers({ triggers: { 'a.b': { pipelines: ['p'] }, ok: { pipelines: ['p'] } } })).toEqual([{ rule: 'ok', pipelines: ['p'], paused: false }]);
});

test('triggersList over the brain client lists the person\'s bindings, sorted by rule', async () => {
  const { client } = brainOn({
    triggers: {
      'zeta-rule': { pipelines: ['b'], paused: true },
      'alpha-rule': { pipelines: ['a', 'b'], project: '/repo' },
    },
  });
  expect(await client.triggersList()).toEqual([
    { rule: 'alpha-rule', pipelines: ['a', 'b'], paused: false, project: '/repo' },
    { rule: 'zeta-rule', pipelines: ['b'], paused: true },
  ]);
});

test('pause writes triggers.<rule>.paused true and resume clears it', async () => {
  const { rig, client } = brainOn({ triggers: { 'release-watcher': { pipelines: ['release-notes'] } } });

  expect(await client.triggersPause('release-watcher')).toEqual({ ok: true });
  expect(bindings(rig.config)['release-watcher']?.paused).toBe(true);
  // The person's own settings file is what was written.
  const local = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as Record<string, unknown>;
  expect(bindings(local)['release-watcher']?.paused).toBe(true);
  expect((await client.triggersList()).find((r) => r.rule === 'release-watcher')?.paused).toBe(true);

  expect(await client.triggersResume('release-watcher')).toEqual({ ok: true });
  expect(bindings(rig.config)['release-watcher']?.paused).toBe(false);
  expect((await client.triggersList()).find((r) => r.rule === 'release-watcher')?.paused).toBe(false);
  // The binding itself is untouched.
  expect(bindings(rig.config)['release-watcher']?.pipelines).toEqual(['release-notes']);
});

test('remove unsets a binding the saved config holds and names the file for one written in config.json', async () => {
  const { rig, client } = brainOn({ triggers: { 'release-watcher': { pipelines: ['release-notes'] } } });
  // A binding the daemon wrote into the person's saved config goes from it.
  expect(await client.triggersPause('saved-rule')).toEqual({ ok: true });
  expect(await client.triggersRemove('saved-rule')).toEqual({ ok: true });
  expect(bindings(rig.config)['saved-rule']).toBeUndefined();
  expect((await client.triggersList()).map((r) => r.rule)).toEqual(['release-watcher']);
  const local = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as Record<string, unknown>;
  expect(bindings(local)['saved-rule']).toBeUndefined();

  // One the person wrote in config.json is named, not touched: the daemon writes
  // config.local.json alone.
  expect(await client.triggersRemove('release-watcher')).toEqual({
    refused: `triggersRemove: the binding «release-watcher» is in ${path.join(hostStateDir(), 'config.json')} — remove it there`,
  });
  expect(bindings(rig.config)['release-watcher']).toEqual({ pipelines: ['release-notes'] });

  expect(await client.triggersRemove('ghost-rule')).toEqual({ refused: 'triggersRemove: no binding named «ghost-rule»' });
  const dotted = await client.triggersRemove('bad.rule');
  if (!('refused' in dotted)) throw new Error('a dotted rule must be refused');
  expect(dotted.refused).toContain('triggersRemove');
});

test('a bad rule name is refused on pause and resume, and nothing is written', async () => {
  const { client } = brainOn({ triggers: { 'release-watcher': { pipelines: ['release-notes'] } } });

  const dotted = await client.triggersPause('bad.rule');
  expect('refused' in dotted).toBe(true);
  if ('refused' in dotted) expect(dotted.refused).toContain('triggersPause');
  const slashed = await client.triggersResume('bad/rule');
  expect('refused' in slashed).toBe(true);
  if ('refused' in slashed) expect(slashed.refused).toContain('triggersResume');
  const empty = await client.triggersPause('  ');
  expect('refused' in empty).toBe(true);
  if ('refused' in empty) expect(empty.refused).toContain('a rule name is required');
  // The grammar admits a newline or a control character, and a rule name is neither: the
  // refusal shows the name flattened and clipped, never the raw text.
  const newline = await client.triggersPause('a\nb');
  expect('refused' in newline).toBe(true);
  if ('refused' in newline) expect(newline.refused).toBe('triggersPause: the rule «a b» is not a rule name — a plain word, no "." or "/" in it');
  const long = 'r'.repeat(2000);
  const tooLong = await client.triggersPause(long);
  expect('refused' in tooLong).toBe(true);
  if ('refused' in tooLong) expect(tooLong.refused).toBe(`triggersPause: the rule «${'r'.repeat(40)}…» is too long — 2000 characters, at most 64`);
  // None of them reached the disk.
  expect(fs.existsSync(path.join(hostStateDir(), 'config.local.json'))).toBe(false);

  // The rule's own name is trimmed, as a schedule's id is.
  expect(await client.triggersPause(' release-watcher ')).toEqual({ ok: true });
  expect((await client.triggersList()).find((r) => r.rule === 'release-watcher')?.paused).toBe(true);
});

test('pausing an unbound rule leaves no phantom row once resumed', async () => {
  const { rig, client } = brainOn({ triggers: { 'release-watcher': { pipelines: ['release-notes'] } } });

  expect(await client.triggersPause('ghost-rule')).toEqual({ ok: true });
  expect((await client.triggersList()).find((r) => r.rule === 'ghost-rule')).toEqual({ rule: 'ghost-rule', pipelines: [], paused: true });

  // Resuming a binding that holds nothing but the pause flag takes the entry out of the
  // saved layer: no `{ rule, pipelines: [], paused: false }` row is left behind.
  expect(await client.triggersResume('ghost-rule')).toEqual({ ok: true });
  expect((await client.triggersList()).map((r) => r.rule)).toEqual(['release-watcher']);
  expect(bindings(rig.config)['ghost-rule']).toBeUndefined();
  const local = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as Record<string, unknown>;
  expect(bindings(local)['ghost-rule']).toBeUndefined();

  // A bound rule keeps its entry: resume clears only the pause flag.
  expect(await client.triggersPause('release-watcher')).toEqual({ ok: true });
  expect(await client.triggersResume('release-watcher')).toEqual({ ok: true });
  expect(bindings(rig.config)['release-watcher']).toEqual({ pipelines: ['release-notes'], paused: false });
});
