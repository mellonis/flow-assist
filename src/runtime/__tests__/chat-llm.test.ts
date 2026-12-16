// The host's LLM service as a plugin reaches it (`services.chatLLM`): the same agent
// loop the chat runs, offered every tool in the registry. A caller that does not pass
// a `confirmWrite` of its own cannot ask the person, so each write the model calls is
// declined and never runs; a plugin that can ask passes its own and is asked.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel } from '../../__tests__/helpers/scripted';
import { png } from '../../__tests__/helpers/image-fixtures';
import { makeFactory } from '../../loader/plugin';
import { assembleToolRegistry } from '../../loader/tools';
import { createServices } from '../services';

import { nativeFetch } from '../../__tests__/helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

function setup() {
  process.env.LLM_TOKEN = 'scripted';
  const ran: string[] = [];
  const make = makeFactory({});
  const plugins = [make('t', { aiTools: [
    { type: 'function', function: { name: 't:save', description: 'save', parameters: { type: 'object', properties: {} } }, write: true, run: async () => { ran.push('save'); return 'saved'; } },
    { type: 'function', function: { name: 't:read', description: 'read', parameters: { type: 'object', properties: {} } }, run: async () => { ran.push('read'); return 'read it'; } },
  ] })];
  const memory = { file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-chatllm-')), 'memory.json') };
  const config: Record<string, unknown> = { ai: { baseUrl: 'http://scripted.model', model: 'scripted', toolLoading: 'all' }, memory };
  const tools = assembleToolRegistry({ plugins, config, repo: { list: async () => [] } as never });
  const services = createServices({ config, tools, onExit: () => {} });
  const model = new ScriptedModel();
  model.install();
  model.script([{ tool: 't:save', args: {} }, { tool: 't:read', args: {} }], [{ text: 'done' }]);
  const results = () => (model.requests.at(-1)!.messages as { role: string; content: unknown }[]).filter((m) => m.role === 'tool').map((m) => String(m.content));
  return { ran, services, results };
}

test('a plugin\'s chatLLM declines every write the model calls and runs the reads', async () => {
  const { ran, services, results } = setup();
  const res = await services.chatLLM([{ role: 'user', content: 'save it' }], {});
  expect(ran).toEqual(['read']);
  const [save, read] = results();
  expect(save).toStartWith('DECLINED:');
  expect(save).toContain('cannot ask the person');
  expect(read).toStartWith('OK:');
  expect(res.toolRuns.map((r) => [r.name, r.outcome])).toEqual([['t:save', 'declined'], ['t:read', 'ok']]);
});

test('a plugin that can ask passes its own confirmWrite, and a yes runs the write', async () => {
  const { ran, services } = setup();
  const asked: string[] = [];
  await services.chatLLM([{ role: 'user', content: 'save it' }], { confirmWrite: (name) => { asked.push(name); return true; } });
  expect(asked).toEqual(['t:save']);
  expect(ran).toEqual(['save', 'read']);
});

// A nested run — the shape a plugin tool's `ctx.chatLLM` and a remote `host.chatLLM`
// take — is held to the model it runs like the chat's own turn is: a tool's returned
// images a text-only model cannot take are named in the result's text, never sent as
// parts (no 400 from the provider).
test('a nested run on a text-only model names the tool\'s images instead of sending them', async () => {
  process.env.LLM_TOKEN = 'scripted';
  const memory = { file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-chatllm-')), 'memory.json') };
  const config: Record<string, unknown> = {
    ai: {
      providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', input: ['text'] } } } },
      toolLoading: 'all',
    },
    memory,
  };
  const plugins = [makeFactory({})('t', { aiTools: [
    { type: 'function', function: { name: 't:shots', description: 'shots', parameters: { type: 'object', properties: {} } }, returnsImages: true,
      run: async () => ({ text: 'Two shots', images: [{ bytes: png(8, 8, 1), name: 'a.png' }, { bytes: png(8, 8, 2), name: 'b.png' }] }) },
  ] })];
  const tools = assembleToolRegistry({ plugins, config, repo: { list: async () => [] } as never });
  const services = createServices({ config, tools, onExit: () => {} });
  const model = new ScriptedModel();
  model.install();
  model.script([{ tool: 't:shots', args: {} }], [{ text: 'Text only.' }]);
  await services.chatLLM([{ role: 'user', content: 'show me' }], { model: 'scripted' });
  const sent = model.requests[1] as unknown as { messages: { role: string; content: unknown }[] };
  expect(sent.messages.find((m) => m.role === 'tool')!.content).toBe(
    'OK: Two shots\n[image not sent: a.png — the model takes no images]\n[image not sent: b.png — the model takes no images]\n[call id: call_0]',
  );
  expect(JSON.stringify(model.requests)).not.toContain('image_url');
  expect(JSON.stringify(model.requests)).not.toContain('base64');
});

// The unnamed variant: the request a nested run makes carries the config's resolved
// default (the `role: 'default'` carrier), so the gate reads THAT model's modality —
// a text-only default names the tool's images instead of sending them.
test('an unnamed nested run is gated against the config\'s default model', async () => {
  process.env.LLM_TOKEN = 'scripted';
  const memory = { file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-chatllm-')), 'memory.json') };
  const config: Record<string, unknown> = {
    ai: {
      providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', input: ['text'] } } } },
      toolLoading: 'all',
    },
    memory,
  };
  const plugins = [makeFactory({})('t', { aiTools: [
    { type: 'function', function: { name: 't:shots', description: 'shots', parameters: { type: 'object', properties: {} } }, returnsImages: true,
      run: async () => ({ text: 'Two shots', images: [{ bytes: png(8, 8, 1), name: 'a.png' }, { bytes: png(8, 8, 2), name: 'b.png' }] }) },
  ] })];
  const tools = assembleToolRegistry({ plugins, config, repo: { list: async () => [] } as never });
  const services = createServices({ config, tools, onExit: () => {} });
  const model = new ScriptedModel();
  model.install();
  model.script([{ tool: 't:shots', args: {} }], [{ text: 'Text only.' }]);
  await services.chatLLM([{ role: 'user', content: 'show me' }], {});
  const sent = model.requests[1] as unknown as { messages: { role: string; content: unknown }[] };
  expect(sent.messages.find((m) => m.role === 'tool')!.content).toBe(
    'OK: Two shots\n[image not sent: a.png — the model takes no images]\n[image not sent: b.png — the model takes no images]\n[call id: call_0]',
  );
  expect(JSON.stringify(model.requests)).not.toContain('image_url');
  expect(JSON.stringify(model.requests)).not.toContain('base64');
});

// No first model to resolve (`baseModel` reads the `role: 'default'` carrier, and a
// legacy flat config carries no providers): the modalities are unknowable — the gate
// stays permissive and the tool's images ride.
test('a nested run on a config with no resolvable model stays permissive', async () => {
  process.env.LLM_TOKEN = 'scripted';
  const memory = { file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-chatllm-')), 'memory.json') };
  const config: Record<string, unknown> = { ai: { baseUrl: 'http://scripted.model', model: 'scripted', toolLoading: 'all' }, memory };
  const plugins = [makeFactory({})('t', { aiTools: [
    { type: 'function', function: { name: 't:shots', description: 'shots', parameters: { type: 'object', properties: {} } }, returnsImages: true,
      run: async () => ({ text: 'Two shots', images: [{ bytes: png(8, 8, 1), name: 'a.png' }, { bytes: png(8, 8, 2), name: 'b.png' }] }) },
  ] })];
  const tools = assembleToolRegistry({ plugins, config, repo: { list: async () => [] } as never });
  const services = createServices({ config, tools, onExit: () => {} });
  const model = new ScriptedModel();
  model.install();
  model.script([{ tool: 't:shots', args: {} }], [{ text: 'Sent.' }]);
  await services.chatLLM([{ role: 'user', content: 'show me' }], {});
  const sent = model.requests[1] as unknown as { messages: { role: string; content: unknown }[] };
  expect(sent.messages.find((m) => m.role === 'tool')!.content).toBe('OK: Two shots\n[call id: call_0]');
  expect(JSON.stringify(model.requests)).toContain('image_url');
});

// A caller that names a model (`opts.model`) runs that model's thinking cap, not the base
// model's: 1 200 non-repeating characters never trip the 24 000 default and are cut at
// the 400 named for `other`.
test("a caller-named model's thinking is held to that model's cap", async () => {
  process.env.LLM_TOKEN = 'scripted';
  const memory = { file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-chatllm-')), 'memory.json') };
  const config: Record<string, unknown> = { ai: { baseUrl: 'http://scripted.model', model: 'scripted', toolLoading: 'all', models: { other: { maxThinkingChars: 400 } } }, memory };
  const tools = assembleToolRegistry({ plugins: [], config, repo: { list: async () => [] } as never });
  const services = createServices({ config, tools, onExit: () => {} });
  const model = new ScriptedModel();
  model.install();
  let thinking = '';
  for (let i = 0; thinking.length < 1_200; i++) thinking += `${i.toString(36)},`;
  model.script([{ thinking, signature: 'sig' }, { text: 'The answer.' }]);
  const res = await services.chatLLM([{ role: 'user', content: 'go on' }], { model: 'other' });
  expect(res.looped?.channel).toBe('reasoning');
  expect(res.looped?.at).toBe(400);
});
