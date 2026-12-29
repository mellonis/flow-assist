// The `/usage` body on a conversation (conversationRig + ScriptedModel): the live line
// over the report's tables, and the `export` form that returns the day × model block
// alone — the copy receipt is the plugin's own line over `services.copy` and lives
// beside the command, not here.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';
import { homeIn } from './helpers/session-files';
import { archiveSession } from '../assistant/sessions';
import { usageRows, usageShardName } from '../assistant/usage-log';
import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

test('the live line is this session\'s totals beside the report tables', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const text = rig.conv.usageBlock('');
  expect(text).toContain('this session:');
  for (const t of ['by day', 'by session', 'by model']) expect(text).toContain(t);
});

test('usage export is the block alone, with no live line', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const text = rig.conv.usageBlock('export');
  expect(text).not.toContain('this session:');
  expect(text).toContain('| day | model |');
});

test('days:N / all / since: parse without breaking the composition', async () => {
  // The fixture records no rows (the scripted model reports none), so the words here
  // prove the ARGUMENT PARSING composes — cutoff/all/export — and never a fabricated
  // count. What the cutoff excludes is the wall clock's business, tested where the row
  // filter lives (rows.filter on `at`).
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  expect(rig.conv.usageBlock('days:1')).toContain('this session:');
  expect(rig.conv.usageBlock('all days:30 export')).toContain('| day | model |');
  expect(rig.conv.usageBlock('since:2026-12-01')).toContain('this session:');
});

test('archiving a session leaves /usage byte-stable and its shard untouched', async () => {
  const model = new ScriptedModel();
  model.usage = { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 60 } };
  model.script([{ text: 'first answer' }], [{ text: 'second answer' }]);
  const rig = conversationRig(model);

  // Two sessions in one home, each with a usage row of its own.
  await rig.conv.send('first question');
  const firstId = rig.conv.sessionId;
  const { outcome } = rig.switchTo();
  expect(outcome).toBe('parked');
  await rig.conv.send('second question');
  const home = homeIn(rig.sessionsDir!, firstId);
  const shard = path.join(home, usageShardName());
  await rig.until(() => usageRows([home]).length === 2);
  expect(fs.existsSync(path.join(home, `${firstId}.json`))).toBe(true);

  // The report sees both sessions' rows, and the shard stands as written.
  const before = rig.conv.usageBlock('');
  const beforeExport = rig.conv.usageBlock('export');
  const shardBefore = fs.readFileSync(shard);
  expect(before).toContain(firstId);
  expect(before).toContain(rig.conv.sessionId);

  expect(archiveSession(home, firstId, 'tok-test')).toBe('archived');
  expect(fs.existsSync(path.join(home, `${firstId}.log.jsonl.gz`))).toBe(true);

  // `/usage` reports the same bytes, and the usage shard is untouched by the archive.
  expect(rig.conv.usageBlock('')).toBe(before);
  expect(rig.conv.usageBlock('export')).toBe(beforeExport);
  expect(fs.readFileSync(shard).equals(shardBefore)).toBe(true);
});
