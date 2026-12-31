// The event-binding half of triggers: what a rule may be called, what a plugin's event
// payload carries, which captures a pipeline takes, and the key one fired event claims
// under. Everything here is pure.
import { expect, test } from 'bun:test';
import { capturesFor, eventDedupeKey, parseEventPayload, RULE_NAME, ruleRefusal } from '../triggers.ts';
import { hashArgs } from '../pipeline-door.ts';
import type { PipelineDef } from '../pipeline-defs.ts';

// A pipeline definition with two declared arguments: `version` and `urgent`.
const def: PipelineDef = {
  name: 'release-notes',
  agent: 'release',
  args: { version: { type: 'string' }, urgent: { type: 'boolean' } },
  allow: '*',
  disabled: false,
  origin: { kind: 'person', path: '/tmp/release-notes.yaml' },
};

test('a rule with a dot or a slash is refused by name', () => {
  const dotted = ruleRefusal('release.watcher');
  expect(dotted).not.toBeNull();
  expect(dotted).toContain('release.watcher');
  expect(dotted).toContain('.');

  const slashed = ruleRefusal('release/watcher');
  expect(slashed).not.toBeNull();
  expect(slashed).toContain('release/watcher');
  expect(slashed).toContain('/');

  // A long rule is clipped in the message, never echoed whole.
  const long = ruleRefusal(`${'a'.repeat(200)}.b`);
  expect(long).not.toBeNull();
  expect(long!.length).toBeLessThan(200);
});

test('a plain rule is accepted and empty or control-character rules are refused', () => {
  expect(RULE_NAME.test('release-watcher')).toBe(true);
  expect(ruleRefusal('release-watcher')).toBeNull();
  expect(ruleRefusal('release_watcher')).toBeNull();

  expect(ruleRefusal('')).toContain('empty');
  expect(ruleRefusal('release\nwatcher')).toContain('control');
  expect(ruleRefusal('release\u0000watcher')).toContain('control');
});

test('the payload is captures plus an optional dryRun; the note text is never read', () => {
  const parsed = parseEventPayload({
    captures: { version: '2.2.4', build: 42, urgent: true },
    dryRun: true,
    note: 'Release 2.2.4 is out — SECRET NOTE',
    text: 'SECRET NOTE',
  });
  expect(parsed).toEqual({ ok: true, captures: { version: '2.2.4', build: 42, urgent: true }, dryRun: true });
  if (parsed.ok) {
    expect(JSON.stringify(parsed)).not.toContain('SECRET NOTE');
    expect(Object.keys(parsed.captures).sort()).toEqual(['build', 'urgent', 'version']);
  }

  // The stamped event the bus carries is `{ plugin, kind, payload }`: the rule rides
  // `kind`, and only the payload's own `captures` and `dryRun` are read.
  const stamped = parseEventPayload({ captures: { version: '2.2.4' } });
  expect(stamped).toEqual({ ok: true, captures: { version: '2.2.4' }, dryRun: false });
});

test('a non-object payload is refused with a message, never a throw', () => {
  for (const bad of [null, undefined, 'text', 42, true, ['captures'], []]) {
    const parsed = parseEventPayload(bad);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain('payload');
  }
  for (const bad of [null, [], 'text', 7]) {
    const parsed = parseEventPayload({ captures: bad });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain('captures');
  }
});

test('a non-scalar capture is refused with a message naming the capture', () => {
  for (const bad of [{ nested: true }, ['x'], null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    const parsed = parseEventPayload({ captures: { version: bad } });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain('version');
  }
  const parsed = parseEventPayload({ captures: { nested: { a: 1 } } });
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) expect(parsed.message).toContain('nested');
});

test('dryRun false is not a rehearsal, captures absent is empty, and a non-boolean dryRun is refused', () => {
  expect(parseEventPayload({})).toEqual({ ok: true, captures: {}, dryRun: false });
  expect(parseEventPayload({ dryRun: false })).toEqual({ ok: true, captures: {}, dryRun: false });
  expect(parseEventPayload({ captures: {}, dryRun: true })).toEqual({ ok: true, captures: {}, dryRun: true });

  const bad = parseEventPayload({ dryRun: 'true' });
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.message).toContain('dryRun');
});

test('a capture no argument declares is dropped and logged', () => {
  const lines: string[] = [];
  const kept = capturesFor(def, { version: '2.2.4', extra: 'nope', note: 'SECRET NOTE' }, (line) => lines.push(line));
  expect(kept).toEqual({ version: '2.2.4' });
  expect(Object.keys(kept)).toEqual(['version']);
  expect(lines).toHaveLength(2);
  expect(lines.some((line) => line.includes('extra'))).toBe(true);
  expect(lines.some((line) => line.includes('note'))).toBe(true);
  expect(lines.every((line) => line.includes('release-notes'))).toBe(true);

  // Declared captures are all kept and nothing is logged.
  const clean: string[] = [];
  expect(capturesFor(def, { version: '2.2.4', urgent: true }, (line) => clean.push(line))).toEqual({ version: '2.2.4', urgent: true });
  expect(clean).toEqual([]);
});

test('the dedupe key names plugin, rule, pipeline and the captures — and no note text', () => {
  const key = eventDedupeKey('repo', 'release-watcher', 'release-notes', { version: '2.2.4' });
  expect(key.startsWith('event:repo:release-watcher:release-notes:')).toBe(true);
  expect(key).toBe(`event:repo:release-watcher:release-notes:${hashArgs({ version: '2.2.4' })}`);

  // The whole path from an event payload with a note to the key: no note text survives.
  const parsed = parseEventPayload({ captures: { version: '2.2.4' }, note: 'the post body' });
  expect(parsed.ok).toBe(true);
  const captures = parsed.ok ? capturesFor(def, parsed.captures, () => {}) : {};
  const values = Object.fromEntries(Object.entries(captures).map(([name, value]) => [name, String(value)]));
  expect(eventDedupeKey('repo', 'release-watcher', 'release-notes', values)).toBe(key);
  expect(key).not.toContain('the post body');

  // The pipeline is in the key: one rule bound to two pipelines claims each on its own.
  expect(eventDedupeKey('repo', 'release-watcher', 'announce', { version: '2.2.4' })).not.toBe(key);
  // Another capture value is another key.
  expect(eventDedupeKey('repo', 'release-watcher', 'release-notes', { version: '2.2.5' })).not.toBe(key);
});

test('the key is stable across the order of the captures', () => {
  const a = eventDedupeKey('repo', 'release-watcher', 'release-notes', { version: '2.2.4', channel: 'stable', urgent: 'true' });
  const b = eventDedupeKey('repo', 'release-watcher', 'release-notes', { urgent: 'true', channel: 'stable', version: '2.2.4' });
  expect(a).toBe(b);
  // hashArgs sorts its keys, so the key does not change with insertion order.
  expect(hashArgs({ a: '1', b: '2' })).toBe(hashArgs({ b: '2', a: '1' }));
});

test('an eventId is kept when it is a non-empty string of at most 200 characters', () => {
  expect(parseEventPayload({ captures: { a: '1' }, eventId: 'e-1' })).toEqual({
    ok: true,
    captures: { a: '1' },
    dryRun: false,
    eventId: 'e-1',
  });
  const longest = 'x'.repeat(200);
  expect(parseEventPayload({ captures: {}, eventId: longest })).toEqual({
    ok: true,
    captures: {},
    dryRun: false,
    eventId: longest,
  });
});

test('an eventId that is not a string of at most 200 characters is dropped, never fails the payload', () => {
  for (const bad of [7, null, '', 'x'.repeat(201), { id: 'e' }, ['e']]) {
    const parsed = parseEventPayload({ captures: { a: '1' }, eventId: bad });
    expect(parsed).toEqual({ ok: true, captures: { a: '1' }, dryRun: false, eventIdDropped: true });
  }
});

test('the dedupe key grows a trailing eventId, and is the captures key without one', () => {
  const old = `event:p:r:pipe:${hashArgs({ a: '1' })}`;
  expect(eventDedupeKey('p', 'r', 'pipe', { a: '1' })).toBe(old);
  expect(eventDedupeKey('p', 'r', 'pipe', { a: '1' }, 'e-1')).toBe(`${old}:e-1`);
  // Two ids on the same captures are two claims; one id is its own claim.
  expect(eventDedupeKey('p', 'r', 'pipe', { a: '1' }, 'e-1')).not.toBe(eventDedupeKey('p', 'r', 'pipe', { a: '1' }, 'e-2'));
});
