// The `/usage` body on a conversation (conversationRig + ScriptedModel): the live line
// over the report's tables, and the `export` form that returns the day × model block
// alone — the copy receipt is the plugin's own line over `services.copy` and lives
// beside the command, not here.
import { expect, test } from 'bun:test';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';

test('the live line is this session\'s totals beside the report tables', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const text = rig.conv.usageBlock('');
  expect(text).toContain('this session:');
  expect(text).toContain('| day | model |');
  expect(text).toContain('peak day:');
  expect(text).toContain('median day:');
  closeRigs();
});

test('usage export is the block alone, with no live line', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const text = rig.conv.usageBlock('export');
  expect(text).not.toContain('this session:');
  expect(text).toContain('| day | model |');
  closeRigs();
});
