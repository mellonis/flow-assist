// A child start over the daemon wire carries the skills it preloads by the four fields the
// wire's `StartChildSpec` names — id, source, path and hash — never a body: the body rides
// the prompt the chat already framed, and `/skill`'s own body keeps its `framed` check.
import { expect, test } from 'bun:test';
import { sessionCarry, startChildSpec } from '../server/daemon';

const base = { kind: 'subagent', label: 'helper', prompt: 'do the work', journalLine: '/subagent do the work' };

test('a start carries a preloaded skill by id, source, path and hash — and the scope that named it', () => {
  const skills = [
    { id: 'plainlog/plainlog', source: 'plugin', path: '/p/plainlog/skills/plainlog/SKILL.md', hash: 'h1' },
    { id: 'journal', source: 'project', path: '/w/.flow-assist/skills/journal/SKILL.md', hash: 'h2', scope: 'plainlog-journal' },
  ];
  const spec = startChildSpec({ ...base, skills });
  expect(typeof spec).not.toBe('string');
  if (typeof spec === 'string') return;
  expect(spec.skills).toEqual(skills);
});

test('a skill with a missing or wrong-typed field is refused, naming the four fields', () => {
  const why = 'startChild: skills must carry id, source, path and hash';
  for (const bad of [
    { id: 'x', source: 'plugin', path: '/p' },
    { id: 'x', source: 'plugin', hash: 'h' },
    { id: 1, source: 'plugin', path: '/p', hash: 'h' },
    { id: 'x', source: 'plugin', path: '/p', hash: 'h', scope: 7 },
    null,
    'plainlog/plainlog',
  ]) {
    expect(startChildSpec({ ...base, skills: [bad] })).toBe(why);
  }
  expect(startChildSpec({ ...base, skills: 'plainlog/plainlog' })).toBe(why);
});

const resolvedScope = { name: 'journal', tools: ['read_file'], skills: 'listed' as const, preload: [], drop: ['memory' as const], auto: null, writes: 'deny' as const };

test('a fresh session carries a resolved scope as it is, and a malformed one is refused by name', () => {
  expect(sessionCarry({ scope: resolvedScope })).toEqual({ scope: resolvedScope });
  expect(sessionCarry({ prompts: ['a'] })).toEqual({ prompts: ['a'] });
  expect(sessionCarry({ scope: { ...resolvedScope, skills: 'every' } })).toBe('newSession: scope.skills must be none, listed or preload');
  expect(sessionCarry({ scope: { ...resolvedScope, name: '' } })).toBe('newSession: scope.name must be a word');
  expect(sessionCarry({ scope: 'journal' })).toBe('newSession: scope must be a resolved scope');
  expect(startChildSpec({ ...base, scope: { ...resolvedScope, drop: ['body'] } })).toBe('startChild: scope.drop must name prompt parts');
});

test('a start with no skills carries none, and the rest of the spec still reaches the brain', () => {
  const spec = startChildSpec({ ...base, writes: 'allow', autoMode: 'reads' });
  expect(typeof spec).not.toBe('string');
  if (typeof spec === 'string') return;
  expect(spec.skills).toBeUndefined();
  expect(spec).toMatchObject({ ...base, writes: 'allow', autoMode: 'reads' });
});
