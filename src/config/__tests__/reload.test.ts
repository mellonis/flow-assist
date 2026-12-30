// `serve --reload`: re-reading the settings files must be a refusal when a file does
// not parse, and an apply that is atomic enough to leave nothing half-done — the
// guard's law, "a settings file the host did not accept is never applied silently".
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { acceptedConfigPath, checkConfigFiles, guardConfigFiles, hostStateDir, loadConfig, resetSessionConfig, unguardConfigFiles } from '../load';
import { reloadConfig } from '../reload';

const local = () => path.join(hostStateDir(), 'config.local.json');
const external = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() + 5000);
  fs.utimesSync(file, t, t);
};
const arm = () => { loadConfig(); guardConfigFiles(); };

beforeEach(() => { fs.rmSync(acceptedConfigPath(), { force: true }); });

afterEach(() => {
  unguardConfigFiles();
  resetSessionConfig();
  fs.rmSync(local(), { force: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
});

test('a file that exists but does not parse refuses the reload, and nothing is applied or recorded', () => {
  arm();
  const running: Record<string, unknown> = { ai: { model: 'kept' } };
  external(local(), '{"ai": {"model": "broken"');
  const report = reloadConfig(running);
  expect(report).toMatchObject({ refused: expect.stringContaining('config.local.json') });
  expect('applied' in report).toBe(false);
  // The running brain still reads what it read before the typo.
  expect((running.ai as { model?: string }).model).toBe('kept');
  // The malformed text was not recorded as accepted: the guard still asks about it.
  expect(checkConfigFiles()).toHaveLength(1);
});

test('a file that parses to something other than an object refuses the reload too', () => {
  arm();
  const running: Record<string, unknown> = { ai: { model: 'kept' } };
  external(local(), '["not", "a", "settings", "object"]');
  const report = reloadConfig(running);
  expect(report).toMatchObject({ refused: expect.stringContaining('config.local.json') });
  expect((running.ai as { model?: string }).model).toBe('kept');
});

test('a reload that applies is recorded as accepted only after the apply succeeds', () => {
  arm();
  const running: Record<string, unknown> = { ai: { maxTokens: 1 } };
  external(local(), JSON.stringify({ ai: { maxTokens: 2 } }));
  const report = reloadConfig(running);
  expect(report).toEqual({ applied: ['ai.maxTokens'], needsRestart: [] });
  expect((running.ai as { maxTokens?: number }).maxTokens).toBe(2);
  expect(checkConfigFiles()).toEqual([]);
});

test('a rebuild that fails puts every touched key back and refuses in its own words', () => {
  const running: Record<string, unknown> = { ai: { maxTokens: 1000, disabledTools: ['a'] } };
  const report = reloadConfig(running, {
    load: () => ({ ai: { maxTokens: 2000, disabledTools: ['a', 'b'] } }),
    rebuildTools: () => { throw new Error('the registry refused b'); },
  });
  expect(report).toEqual({ refused: 'reload: the registry refused b — nothing was applied' });
  expect(running.ai).toEqual({ maxTokens: 1000, disabledTools: ['a'] });
});

// The providers invariants a `config set` is refused with hold for the files a reload
// reads too: a reload that would leave the map incoherent is refused before anything
// is applied, and the files are not recorded as accepted.
test('a reload that would leave the providers map incoherent is refused, and nothing is applied or accepted', () => {
  arm();
  const running: Record<string, unknown> = { ai: { providers: { one: { default: true } } } };
  external(local(), JSON.stringify({ ai: { providers: { one: { default: true }, two: { default: true } } } }));
  const report = reloadConfig(running);
  expect(report).toEqual({ refused: 'reload: config: ai.providers marks 2 defaults (one, two) — exactly one — nothing was applied' });
  expect(running.ai).toEqual({ providers: { one: { default: true } } });
  // Not accepted: the guard still asks about the file.
  expect(checkConfigFiles()).toHaveLength(1);
});

// The flat keys the start gate refuses with the move line refuse a reload too: the
// schema strips a key it does not carry, so the line is its own check over the files
// a reload reads — one refusal per shape violation, wherever the subtree is checked.
test('a reload whose files hold the removed flat keys is refused, and nothing is applied or accepted', () => {
  arm();
  const running: Record<string, unknown> = { ai: { providers: { one: { default: true, models: { m: { role: 'default' } } } } } };
  external(local(), JSON.stringify({ ai: { provider: 'openai', baseUrl: 'https://old.example/v1', model: 'gpt' } }));
  const report = reloadConfig(running);
  expect(report).toEqual({ refused: 'reload: config: ai.provider/ai.baseUrl/ai.tokenEnv/ai.model/ai.models/ai.roles are gone — move them to ai.providers.default (docs/config.md) — nothing was applied' });
  expect(Object.keys((running.ai as { providers?: Record<string, unknown> }).providers ?? {})).toEqual(['one']);
  // Not accepted: the guard still asks about the file.
  expect(checkConfigFiles()).toHaveLength(1);
});

test('a reload whose ai subtree holds is applied as before', () => {
  arm();
  const provider = { default: true, models: { m: { role: 'default' } } };
  const running: Record<string, unknown> = { ai: { providers: { one: provider }, maxTokens: 1 } };
  external(local(), JSON.stringify({ ai: { providers: { one: provider }, maxTokens: 2 } }));
  expect(reloadConfig(running)).toEqual({ applied: ['ai.maxTokens'], needsRestart: [] });
  expect((running.ai as { maxTokens?: number }).maxTokens).toBe(2);
});
