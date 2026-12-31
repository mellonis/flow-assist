// The auto mode's decision: which confirmation it answers for the person, and what
// the hint line and the change message say — with `shell.autoRun` off and on.
import { expect, test } from 'bun:test';
import { autoBadge, autoConfirms, autoRestored, autoSaid, neverAutomatic } from '../auto';

const off = { autoRun: false, hostShell: true };
const on = { autoRun: true, hostShell: true };

test('without shell.autoRun only `all` answers, and never for the three guarded calls', () => {
  for (const mode of ['ask', 'reads'] as const) {
    for (const name of ['notes_write', 'run_command', 'web_fetch', 'config_set']) expect(autoConfirms(mode, name, off)).toBe(false);
  }
  expect(autoConfirms('all', 'notes_write', off)).toBe(true);
  for (const name of ['run_command', 'web_fetch', 'config_set', 'x:run_command', 'x:config_set']) {
    expect({ name, auto: autoConfirms('all', name, off) }).toEqual({ name, auto: false });
  }
});

test('with shell.autoRun `all` answers the host\'s run_command too — nothing else changes', () => {
  expect(autoConfirms('all', 'run_command', on)).toBe(true);
  expect(autoConfirms('all', 'notes_write', on)).toBe(true);
  // A plugin's tool of the same name is not the host's shell.
  for (const name of ['x:run_command', 'web_fetch', 'config_set', 'x:web_fetch']) {
    expect({ name, auto: autoConfirms('all', name, on) }).toEqual({ name, auto: false });
  }
  // The key alone is not a consent: the mode has to be `all` as well.
  for (const mode of ['ask', 'reads'] as const) expect(autoConfirms(mode, 'run_command', on)).toBe(false);
  expect(neverAutomatic('run_command', on)).toBe(false);
  expect(neverAutomatic('run_command', off)).toBe(true);
});

test('a run_command that is not the host\'s shell tool is never lifted, even holding the bare name', () => {
  const plugin = { autoRun: true, hostShell: false };
  expect(autoConfirms('all', 'run_command', plugin)).toBe(false);
  expect(neverAutomatic('run_command', plugin)).toBe(true);
});

test('shell_kill is never automatic on its own: the auto mode answers it only with shell.autoRun and the host\'s own def', () => {
  const on = { autoRun: true, hostShell: true };
  const off = { autoRun: false, hostShell: true };
  const plugin = { autoRun: true, hostShell: false };
  expect(autoConfirms('all', 'shell_kill', off)).toBe(false);
  expect(autoConfirms('all', 'shell_kill', plugin)).toBe(false);
  expect(autoConfirms('all', 'x:shell_kill', on)).toBe(false);
  expect(autoConfirms('all', 'shell_kill', on)).toBe(true);
  for (const mode of ['ask', 'reads'] as const) expect(autoConfirms(mode, 'shell_kill', on)).toBe(false);
  expect(neverAutomatic('shell_kill', off)).toBe(true);
});

test('the hint line says writes + commands only when both hold', () => {
  expect(autoBadge('all', true)).toBe('auto: writes + commands');
  expect(autoBadge('all', false)).toBe('auto: writes');
  expect(autoBadge('reads', true)).toBe('auto: reads');
  expect(autoBadge('ask', true)).toBe('');
});

test('the change message names what still asks', () => {
  expect(autoSaid('all', false)).toContain('run_command, shell_kill, an unlisted web_fetch and config_set still ask');
  const both = autoSaid('all', true);
  expect(both).toStartWith('auto: writes + commands');
  expect(both).toContain('an unlisted web_fetch and config_set still ask');
  expect(both).not.toContain('run_command,');
  expect(autoSaid('reads', true)).toBe(autoSaid('reads', false));
});

test('while held, `all` answers nothing: writes, run_command and shell_kill all ask, with or without shell.autoRun', () => {
  const held = { autoRun: false, hostShell: true, held: true };
  const heldRun = { autoRun: true, hostShell: true, held: true };
  for (const run of [held, heldRun]) {
    for (const name of ['notes_write', 'mcp:write_file', 'run_command', 'shell_kill', 'x:run_command']) {
      expect({ name, auto: autoConfirms('all', name, run) }).toEqual({ name, auto: false });
    }
    for (const mode of ['ask', 'reads'] as const) expect(autoConfirms(mode, 'notes_write', run)).toBe(false);
  }
  // A hold that is off leaves the mode's own answer alone.
  expect(autoConfirms('all', 'notes_write', { ...held, held: false })).toBe(true);
  expect(autoConfirms('all', 'run_command', { ...heldRun, held: false })).toBe(true);
});

test('the hint line says writes held while `all` runs on a loaded MCP-served skill; reads and ask ignore the hold', () => {
  expect(autoBadge('all', false, true)).toBe('auto: writes (held: mcp skill)');
  expect(autoBadge('all', true, true)).toBe('auto: writes (held: mcp skill)');
  expect(autoBadge('reads', true, true)).toBe('auto: reads');
  expect(autoBadge('ask', true, true)).toBe('');
  expect(autoBadge('all', false, false)).toBe('auto: writes');
  expect(autoBadge('all', true, false)).toBe('auto: writes + commands');
});

test('the restored note and the change message carry the hold', () => {
  expect(autoRestored('all', false, true)).toBe('auto: writes (held: mcp skill) — restored with this session');
  expect(autoRestored('all', true, true)).toBe('auto: writes (held: mcp skill) — restored with this session');
  expect(autoRestored('reads', true, true)).toBe('auto: reads — restored with this session');
  expect(autoSaid('all', false, true)).toBe('auto: writes (held: mcp skill) — an MCP-served skill is loaded in this conversation, so every write and command still asks');
  expect(autoSaid('all', true, true)).toBe(autoSaid('all', false, true));
  expect(autoSaid('reads', false, true)).toBe(autoSaid('reads', false));
});
