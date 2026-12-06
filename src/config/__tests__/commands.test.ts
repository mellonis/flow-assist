import { expect, test } from 'bun:test';
import { stringWidth } from '@flowtty/core';
import { BASE_COMMANDS, completeCommand, parseCommand, validateCommand, argCount, findCommand, helpText } from '../commands';

test('BASE_COMMANDS has only generic host commands', () => {
  const names = BASE_COMMANDS.map(c => c.name);
  expect(names.sort()).toEqual(['cache', 'clear', 'config', 'help', 'perf', 'plugins', 'quit']);
  // `view` and `back` set a state nothing in the host reads: listed, and silent.
  expect(names).not.toContain('view');
  expect(names).not.toContain('back');
  // The host's UI is English throughout.
  for (const c of BASE_COMMANDS) expect(c.description).not.toMatch(/[а-яё]/i);
  expect(names).not.toContain('open');
  expect(names).not.toContain('search');
});

test('parseCommand splits name and rawArgs', () => {
  const p = parseCommand('config set ai.model gpt');
  expect(p!.name).toBe('config');
  expect(p!.rawArgs).toBe('set ai.model gpt');
});

test('validateCommand checks arity and returns null when ok', () => {
  const cmd = findCommand('help')!;
  expect(validateCommand(cmd, 0)).toBeNull();
  expect(validateCommand({ ...cmd, minArgs: 1 }, 0)).toMatch(/Not enough arguments/);
});

test('argCount counts whitespace-separated words', () => {
  expect(argCount('a b  c')).toBe(3);
});

test('a command that declares values has its first argument completed from them', () => {
  const got: string[] = [];
  const cmds = [
    ...BASE_COMMANDS,
    { name: 'mode', usage: 'mode <where>', minArgs: 1, maxArgs: 1, description: 'Move', values: ['panel', 'window', 'full'] },
    // A function is read when the line is drawn — for a list that changes — and a
    // value may carry a label, shown beside its word.
    { name: 'open', usage: 'open <n>', minArgs: 1, maxArgs: 1, description: 'Open', values: () => { got.push('asked'); return [{ value: '1', label: 'first' }, '2']; } },
  ];
  expect(completeCommand('mode ', cmds)).toMatchObject({ head: '', hasSpace: true, best: 'panel', candidates: ['panel', 'window', 'full'] });
  expect(completeCommand('mode wi', cmds)).toMatchObject({ head: 'wi', best: 'window', candidates: ['window'] });
  // Typed whole: nothing is left to offer (the walk from `mode ` is how the values
  // are stepped through).
  expect(completeCommand('mode panel', cmds)).toMatchObject({ head: 'panel', best: 'panel', candidates: ['panel'] });
  // The values are the first argument's only.
  expect(completeCommand('mode panel x', cmds).candidates).toEqual([]);
  const open = completeCommand('open ', cmds);
  expect(open.candidates).toEqual(['1', '2']);
  expect(open.labels).toEqual({ '1': 'first' });
  expect(got).toEqual(['asked']);
  // A command with no values still gets none for its argument.
  expect(completeCommand('help ', cmds).candidates).toEqual([]);
  // A function that throws is an empty list, not a broken line.
  expect(completeCommand('x ', [{ name: 'x', usage: 'x', minArgs: 0, maxArgs: 1, description: '', values: () => { throw new Error('no'); } }]).candidates).toEqual([]);
});
// A plugin's usage may carry a flag or a ZWJ sequence: one cluster, two cells. The
// descriptions start in one column, counted in cells, not in UTF-16 units.
test('helpText pads usage to one column by cells', () => {
  const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
  const flag = '\u{1F1F7}\u{1F1FA}';
  const lines = helpText([
    { name: 'a', usage: `a ${family}`, description: 'first' },
    { name: 'b', usage: `b ${flag}`, description: 'second' },
    { name: 'c', usage: 'c', description: 'third' },
  ] as never).split('\n');
  for (const [i, d] of [[0, 'first'], [1, 'second'], [2, 'third']] as const) {
    const line = lines[i]!;
    expect(stringWidth(line.slice(0, line.indexOf(d)))).toBe(25);
  }
});

// `--session` is a flag, not a key: the key after it completes as it does without it,
// and the flag itself is offered where a key would start with `-`.
test('config set --session completes the key after the flag, and offers the flag', () => {
  const cfg = { ui: { verbs: ['x'] } };
  const key = completeCommand('config set --session ui.v', BASE_COMMANDS, cfg);
  expect(key).toMatchObject({ head: 'ui.v', best: 'ui.verbs' });
  const flag = completeCommand('config set --se', BASE_COMMANDS, cfg);
  expect(flag).toMatchObject({ head: '--se', best: '--session', candidates: ['--session'] });
  // A value after the flag and the key completes like any other value.
  expect(completeCommand('config set --session cache.enabled t', BASE_COMMANDS, { cache: { enabled: true } })).toMatchObject({ best: 'true' });
});

test('the words after `config` read the same on the line and in the CLI', async () => {
  const { parseConfigArgs, unquoteValue, describeConfigValue } = await import('../commands');
  expect(parseConfigArgs(['set', '--session', 'ui.verbs', '["a",', '"b"]'])).toEqual({ sub: 'set', key: 'ui.verbs', value: '["a", "b"]', session: true });
  expect(parseConfigArgs(['set', 'ui.mouse', 'false'])).toEqual({ sub: 'set', key: 'ui.mouse', value: 'false', session: false });
  expect(parseConfigArgs(['get', 'ui.mouse'])).toEqual({ sub: 'get', key: 'ui.mouse', session: false });
  expect(unquoteValue(`'["Thinking"]'`)).toBe('["Thinking"]');
  expect(unquoteValue('"Ada Lovelace"')).toBe('Ada Lovelace');
  expect(unquoteValue(`'half"`)).toBe(`'half"`);
  expect(describeConfigValue('ui.verbs', ['a'], 'session')).toBe('["a"] · session');
  expect(describeConfigValue('ui.verbs', undefined, 'default')).toBe('no key ui.verbs · default');
});

// What the y/n block shows must be typable on the `:` line as shown: the line read back
// through the `:` line's own parsing gives the same value. (The line joins its words with
// one space, so a run of spaces inside quotes comes back as one — not tried here.)
test('the config set line reads back as the value it shows', async () => {
  const { configSetLine, parseConfigArgs, unquoteValue } = await import('../commands');
  const { parseValue } = await import('../load');
  const values: unknown[] = [["Don't panic"], "Don't", 'Ada Lovelace', 'a#b', ['say "hi"', "it's"], ['Thinking'], false, 42, 'plain'];
  for (const value of values) {
    const line = configSetLine('ui.verbs', value, 'session');
    const args = parseConfigArgs(line.split(/\s+/).filter(Boolean).slice(1));
    expect({ line, back: parseValue(unquoteValue(args.value ?? '')) }).toEqual({ line, back: value });
  }
  expect(configSetLine('user.name', "Don't", 'saved')).toBe(`config set user.name "Don't"`);
  // A control character is drawn as its escape: the line stays one line.
  expect(configSetLine('user.name', 'a\nb', 'saved')).toBe(`config set user.name 'a\\nb'`);
});

// A command whose later words take values too (`mcp disable <server>`) declares
// `complete(words)`: given the words before the one being typed, the values it may be.
test('complete(words) completes every word of a command\'s argument, each from the words before it', () => {
  const servers = ['webstorm', 'safari'];
  const cmd = {
    name: 'mcp:mcp', usage: 'mcp', minArgs: 0, maxArgs: -1, description: '',
    complete: (words: string[]) => (words.length === 0 ? ['disable', 'enable', 'tools'] : words.length === 1 && words[0] !== 'add' ? servers.map((s) => ({ value: s, label: 'http' })) : []),
  };
  expect(completeCommand('mcp ', [cmd] as never)).toMatchObject({ head: '', best: 'disable', candidates: ['disable', 'enable', 'tools'] });
  expect(completeCommand('mcp di', [cmd] as never)).toMatchObject({ head: 'di', best: 'disable' });
  expect(completeCommand('mcp disable ', [cmd] as never)).toMatchObject({ head: '', best: 'webstorm', candidates: ['webstorm', 'safari'], labels: { webstorm: 'http', safari: 'http' } });
  expect(completeCommand('mcp disable sa', [cmd] as never)).toMatchObject({ head: 'sa', best: 'safari', candidates: ['safari'] });
  expect(completeCommand('mcp disable safari ', [cmd] as never).candidates).toEqual([]);
  // A throwing `complete` is no values.
  expect(completeCommand('mcp ', [{ ...cmd, complete: () => { throw new Error('x'); } }] as never).candidates).toEqual([]);
});

test('config set completes every key of the host schema on an empty config, nested optional objects included', () => {
  expect(completeCommand('config set agents.', BASE_COMMANDS, {}).candidates).toEqual(['agents.maxAuto']);
  expect(completeCommand('config set ai.task', BASE_COMMANDS, {}).candidates).toEqual(['ai.taskRounds']);
  expect(completeCommand('config get ai.thinking.', BASE_COMMANDS, {}).candidates).toEqual(['ai.thinking.adaptive', 'ai.thinking.budgetTokens']);
  expect(completeCommand('config unset shell.max', BASE_COMMANDS, {}).candidates).toEqual(['shell.maxBackground', 'shell.maxChars']);
  expect(completeCommand('config set ke', BASE_COMMANDS, {}).candidates).toEqual(['keys']);
});

test('config set completes an enum value from the schema, and a boolean one', () => {
  expect(completeCommand('config set agents.maxAuto ', BASE_COMMANDS, {}).candidates).toEqual(['all', 'ask', 'reads']);
  expect(completeCommand('config set ai.toolLoading o', BASE_COMMANDS, {})).toMatchObject({ best: 'onDemand' });
  expect(completeCommand('config set ai.stream ', BASE_COMMANDS, {}).candidates).toEqual(['true', 'false']);
});

test('an enum key that is set still completes its values from the schema', () => {
  expect(completeCommand('config set agents.maxAuto ', BASE_COMMANDS, { agents: { maxAuto: 'ask' } }).candidates).toEqual(['all', 'ask', 'reads']);
  expect(completeCommand('config set ai.toolLoading ', BASE_COMMANDS, { ai: { toolLoading: 'all' } }).candidates).toEqual(['all', 'onDemand']);
});

test('a group of the host schema completes one segment deeper at its parent\'s dot', () => {
  const c = completeCommand('config set ai.', BASE_COMMANDS, {}).candidates;
  expect(c).toEqual(expect.arrayContaining(['ai.thinking', 'ai.autoCompact', 'ai.images', 'ai.recall', 'ai.taskRounds']));
  expect(c).not.toContain('ai.thinking.adaptive');
});

test('a command name is offered with its description, an alias with its command\'s', () => {
  const c = completeCommand('c', BASE_COMMANDS, {});
  expect(c.candidates).toEqual(expect.arrayContaining(['cache', 'clear', 'clear-cache', 'config']));
  expect(c.details!.cache).toBe(findCommand('cache')!.description);
  expect(c.details!['clear-cache']).toBe(findCommand('clear')!.description);
  expect(completeCommand('config ', BASE_COMMANDS, {}).details).toMatchObject({ get: expect.any(String), set: expect.any(String), unset: expect.any(String), help: expect.any(String) });
  expect(Object.keys(completeCommand('config s', BASE_COMMANDS, {}).details!)).toEqual(['set']);
});

test('a config key is offered with its value, or its default, and the schema\'s description', async () => {
  const { z } = await import('zod');
  const schema = z.object({
    mode: z.enum(['a', 'b']).default('a').describe('which way'),
    size: z.number().optional(),
    flag: z.boolean().default(true),
    plain: z.string().optional().describe('only a description'),
  });
  const set = completeCommand('config get ', BASE_COMMANDS, { mode: 'b', size: 3 }, schema).details!;
  expect(set.mode).toBe('"b" · which way');
  expect(set.size).toBe('3');
  // Not set: the default the schema holds, and the description.
  const unset = completeCommand('config get ', BASE_COMMANDS, {}, schema).details!;
  expect(unset.mode).toBe('default "a" · which way');
  expect(unset.flag).toBe('default true');
  expect(unset.plain).toBe('only a description');
  expect(unset.size).toBeUndefined();
});

test('a secret-looking key\'s detail is masked, whatever its value', () => {
  const d = completeCommand('config get ', BASE_COMMANDS, { ai: { apiKey: 'sk-live-1' }, plugins: { x: { token: 'tok_1', name: 'n' } } }).details!;
  expect(d['ai.apiKey']).toBe('‹masked›');
  expect(d['plugins.x.token']).toBe('‹masked›');
  expect(d['plugins.x.name']).toBe('"n"');
});

// A daemon-only name is offered by the prefix the person typed, as every other name is:
// an unknown word never lists a command it has nothing to do with, and Tab never rewrites
// the line into one.
const held = [{ plugin: 'srv', commands: [{ name: 'srv' }, { name: 'sync' }] }];
const complete = (text: string) => completeCommand(text, BASE_COMMANDS, undefined, undefined, held);

test('a non-matching prefix offers no daemon-only name', async () => {
  const { lineTab, lineView } = await import('../commandline');
  // Unknown words: no candidate, no Tab target.
  expect(complete('zz')).toMatchObject({ best: '', candidates: [] });
  expect(complete('z')).toMatchObject({ best: '', candidates: [] });
  // Tab writes the line back as typed — no unrelated name in its place.
  expect(lineTab('zz', null, complete)).toEqual({ input: 'zz', walk: null });
  // The candidate list beside the line (`others`) is empty just the same.
  expect(lineView('zz', 2, null, complete).others).toEqual([]);
});

test('a prefix narrows daemon-only names', async () => {
  const { lineView } = await import('../commandline');
  // `sr` is `srv` alone: `sync` is not a candidate and not among the others Tab walks.
  expect(complete('sr')).toMatchObject({ best: 'srv', candidates: ['srv'] });
  expect(lineView('sr', 2, null, complete).others).toEqual([]);
  // `sy` is `sync` alone.
  expect(complete('sy')).toMatchObject({ best: 'sync', candidates: ['sync'] });
  // A prefix both names share offers both.
  expect(complete('s').candidates).toEqual(['srv', 'sync']);
});
