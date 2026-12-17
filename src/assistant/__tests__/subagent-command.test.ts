import { expect, test } from 'bun:test';
import { agentCompletions, agentListing, baseSubagentLabel, closeTargetIndex, failedLabelRefusal, parseSubagentLine, stopTargetIndex, subagentLabel, subagentListing, tellTargetIndex } from '../subagent-command.ts';

test('a bare line lists; stop as the first word is the stop command', () => {
  expect(parseSubagentLine('  ')).toEqual({ kind: 'list' });
  expect(parseSubagentLine('stop 2')).toEqual({ kind: 'stop', target: '2' });
  expect(parseSubagentLine('STOP the-label')).toEqual({ kind: 'stop', target: 'the-label' });
  expect(parseSubagentLine('stop')).toMatchObject({ kind: 'error' });
  // Only the first word: a later `stop` is part of the prompt.
  expect(parseSubagentLine('please stop 2')).toMatchObject({ kind: 'start', prompt: 'please stop 2' });
});

test('`close` as the first word is the close command, and its target is the rest of the line', () => {
  expect(parseSubagentLine('close 2')).toEqual({ kind: 'close', target: '2' });
  expect(parseSubagentLine('CLOSE the-label')).toEqual({ kind: 'close', target: 'the-label' });
  expect(parseSubagentLine('close')).toMatchObject({ kind: 'error' });
  // Only the first word: a later `close` is part of the prompt.
  expect(parseSubagentLine('please close 2')).toMatchObject({ kind: 'start', prompt: 'please close 2' });
});

test('the flags count only as leading words, and the prompt keeps its spacing', () => {
  expect(parseSubagentLine('--with-context  --auto a  b\nc')).toEqual({ kind: 'start', prompt: 'a  b\nc', withContext: true, auto: true });
  expect(parseSubagentLine('read --auto the log')).toEqual({ kind: 'start', prompt: 'read --auto the log', withContext: false, auto: false });
  expect(parseSubagentLine('--with-contextual idea')).toMatchObject({ kind: 'start', prompt: '--with-contextual idea', withContext: false });
  expect(parseSubagentLine('--auto')).toMatchObject({ kind: 'error' });
});

test('a label is cut from the first words and made unique among the live ones', () => {
  expect(subagentLabel('Find the failing test in src', [])).toBe('find-the-failing');
  expect(subagentLabel('Find the failing test', ['find-the-failing'])).toBe('find-the-failing-2');
  expect(subagentLabel('Find the failing test', ['find-the-failing', 'find-the-failing-2'])).toBe('find-the-failing-3');
  expect(subagentLabel('   ??? ', [])).toBe('subagent');
  expect(subagentLabel('Проверь последний коммит', [])).toBe('проверь-последний-коммит');
});

const running = (label: string, over = {}) => ({ key: `k${label}`, label, kind: 'subagent' as const, status: 'working' as const, startedAt: 1_000, until: null, ...over });

test('a stop names a running child by its number in the last listing or by its label', () => {
  const list = [running('a'), running('B')];
  expect(stopTargetIndex(list, '2', ['a', 'B'])).toBe(1);
  expect(stopTargetIndex(list, '3', ['a', 'B'])).toBe(-1);
  expect(stopTargetIndex(list, '0', ['a', 'B'])).toBe(-1);
  expect(stopTargetIndex(list, 'b', null)).toBe(1);
  expect(stopTargetIndex(list, 'nope', ['a', 'B'])).toBe(-1);
  // No listing was printed: a number names nothing.
  expect(stopTargetIndex(list, '1', null)).toBe(-1);
  // The listing said 1 a, 2 b, 3 c; a has ended since. Number 2 is still b, number 1 is gone.
  const later = [running('b'), running('c')];
  expect(stopTargetIndex(later, '2', ['a', 'b', 'c'])).toBe(0);
  expect(stopTargetIndex(later, '1', ['a', 'b', 'c'])).toBe(-1);
});

test('a close names a live child the way a stop does: a number against the last listing, a name against the labels', () => {
  const list = [running('a'), running('B', { status: 'idle', startedAt: null })];
  expect(closeTargetIndex(list, '2', ['a', 'B'])).toBe(1);
  expect(closeTargetIndex(list, '3', ['a', 'B'])).toBe(-1);
  expect(closeTargetIndex(list, 'b', null)).toBe(1);
  expect(closeTargetIndex(list, 'nope', ['a', 'B'])).toBe(-1);
  expect(closeTargetIndex(list, '1', null)).toBe(-1);
});

test('the listing numbers the running ones, then the ended ones with duration and tokens', () => {
  expect(subagentListing([], [])).toBe('no subagents here');
  const text = subagentListing(
    [running('w', { startedAt: 0 }), running('q', { status: 'queued', startedAt: null }), running('d', { status: 'delayed', startedAt: null, until: 5 * 60_000 }), running('t', { kind: 'task', startedAt: 60_000 })],
    [{ label: 'x', kind: 'subagent', outcome: 'answer', ms: 123_000, tokens: 14_200 }, { label: 'y', kind: 'subagent', outcome: 'failed', ms: 400, tokens: 0 }, { label: 'z', kind: 'subagent', outcome: 'stopped', ms: 5_000, tokens: 800 }, { label: 'e', kind: 'task', outcome: 'closed' }],
    72_000,
  );
  expect(text.split('\n')).toEqual([
    '1 · w · working · 1m 12s',
    '2 · q · queued',
    '3 · d · in 3m 48s',
    '4 · t (task) · working · 12s',
    'x · done · 2m 3s · 14k tokens',
    'y · failed · <1s',
    'z · stopped · 5s · 800 tokens',
    'e (task) · closed',
  ]);
});

test('the listing numbers a sleeping subagent with the rest, and says answered once a later answer is unread', () => {
  // The `answered` badge is not the resting mark: a child with an unread later answer but
  // a last run that did not answer stays listed, in the default listing too.
  const text = subagentListing([
    { key: 'kworker', label: 'worker', kind: 'subagent', status: 'working', startedAt: 0, until: null },
    { key: 'krester', label: 'rester', kind: 'subagent', status: 'idle', startedAt: null, until: null },
    { key: 'ktalker', label: 'talker', kind: 'subagent', status: 'idle', startedAt: null, until: null, answered: true },
  ], [], 5_000);
  expect(text.split('\n')).toEqual(['1 · worker · working · 5s', '2 · rester · sleeping', '3 · talker · answered']);
});

test('the collapsed listing hides resting children behind one summary line', () => {
  const rester = (label: string, kind: 'subagent' | 'task' = 'subagent') => ({ key: `k${label}`, label, kind, status: 'idle' as const, startedAt: null, until: null, resting: true });
  const text = subagentListing(
    [running('w1', { startedAt: 0 }), rester('r1'), running('w2', { startedAt: 0 }), rester('r2', 'task'), rester('r3')],
    [{ label: 'x', kind: 'subagent', outcome: 'answer', ms: 1_000, tokens: 100 }],
    5_000,
  );
  // The numbers count the LISTED rows only: the resting ones leave no gaps.
  expect(text.split('\n')).toEqual([
    '1 · w1 · working · 5s',
    '2 · w2 · working · 5s',
    '◦ 3 children resting — list all to show them',
    'x · done · 1s · 100 tokens',
  ]);
});

test('a delivered (last-run-answer) idle child folds; a child whose last run did not answer does not fold', () => {
  // A plain tell-conversation sleeper: idle, its last run did not end with an answer.
  const sleeper = subagentListing(
    [running('w', { startedAt: 0 }), { key: 'ks', label: 'sleeper', kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null }],
    [],
    5_000,
  );
  expect(sleeper.split('\n')).toEqual(['1 · w · working · 5s', '2 · sleeper · sleeping']);
  // The child whose last run ended with an answer folds behind the line, whatever the
  // `answered` badge says — a first-turn answer never sets one.
  const delivered = subagentListing(
    [running('w2', { startedAt: 0 }), { key: 'kd', label: 'delivered', kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null, resting: true }],
    [],
    5_000,
  );
  expect(delivered.split('\n')).toEqual(['1 · w2 · working · 5s', '◦ 1 children resting — list all to show them']);
  // A failed child is never resting, the mark notwithstanding, and reads `failed`.
  const broken = { key: 'kf', label: 'broken', kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null, resting: true, failed: true };
  expect(subagentListing([broken], [], 5_000)).toBe('1 · broken · failed');
  expect(subagentListing([broken], [], 5_000, { all: true })).toBe('1 · broken · failed');
});

// ── the failed mark: a start whose label a live failed child holds is refused ──
test('the base label is the cut a start would take, before uniqueLabel suffixes', () => {
  expect(baseSubagentLabel('Find the failing test in src')).toBe('find-the-failing');
  expect(baseSubagentLabel('Find the failing test')).toBe('find-the-failing');
  expect(baseSubagentLabel('   ??? ')).toBe('subagent');
  // The suffixing itself is unchanged: every collision but a failed child's keeps it.
  expect(subagentLabel('Find the failing test', ['find-the-failing'])).toBe('find-the-failing-2');
});

test('a start whose base label a live failed child holds is refused with the resume route', () => {
  const failed = running('review-the-diff', { status: 'idle' as const, startedAt: null, failed: true });
  expect(failedLabelRefusal([failed], 'review-the-diff'))
    .toBe('«review-the-diff» holds a failed child — tell review-the-diff continue to resume, or close it first');
  // No failed child holds the label: no refusal — today's suffixing takes it.
  expect(failedLabelRefusal([running('review-the-diff')], 'review-the-diff')).toBeNull();
  expect(failedLabelRefusal([failed], 'other-work')).toBeNull();
  // A sleeping-answered child of the same label is today's collision, never a refusal.
  expect(failedLabelRefusal([running('review-the-diff', { status: 'idle' as const, startedAt: null, resting: true })], 'review-the-diff')).toBeNull();
});

test('the refusal names the target the listing shows: the label, or the row\'s number when the label is not one row', () => {
  // One live child answers to the label: the label itself is the target.
  const one = running('review', { status: 'idle' as const, startedAt: null, failed: true });
  expect(failedLabelRefusal([one], 'review')).toContain('tell review continue');
  // Two live children carry it (the model's own starts never suffix): a label `tell`
  // cannot resolve alone, so the refusal names the failed one's row instead.
  const other = running('review', { key: 'k2', status: 'idle' as const, startedAt: null });
  expect(failedLabelRefusal([one, other], 'review')).toContain('tell 1 continue');
  // The number counts the LISTED rows: a working child ahead of it takes row 1.
  const worker = running('scout', { key: 'k3' });
  expect(failedLabelRefusal([worker, one, other], 'review')).toContain('tell 2 continue');
});

test('the refusal\'s target is one `tell` resolves: a hidden resting twin counts in the ambiguity', () => {
  // A hidden resting child carries the failed child's label: `tell` reads a label against
  // the LIVE children (a resting one included), so the label would name two and the
  // refusal must not say it — the number the current listing prints does name the child.
  const failed = running('review', { key: 'k1', status: 'idle' as const, startedAt: null, failed: true });
  const hidden = running('review', { key: 'k2', status: 'idle' as const, startedAt: null, resting: true });
  const refusal = failedLabelRefusal([failed, hidden], 'review');
  expect(refusal).toContain('tell 1 continue');
  // The target the refusal names is one `tell` resolves, to the FAILED child.
  expect(tellTargetIndex([failed, hidden], '1', ['review'])).toEqual({ at: 0 });
  // A hidden twin AHEAD of the failed child takes the number's row: neither the label nor
  // a number names the failed child, so the refusal names the node key — the one target
  // that is never ambiguous.
  const keyed = failedLabelRefusal([hidden, failed], 'review');
  expect(keyed).toContain('tell k1 continue');
  expect(tellTargetIndex([hidden, failed], '1', ['review'])).toEqual({ at: 0 }); // the resting twin, not the failed one
});

test('the refusal reads the base cut with its unique suffix: a failed x-2 refuses a start cutting to x', () => {
  // The label an earlier collision left (x-2) is one a fresh brief's base still cuts to:
  // the start would take x and suffix -3 over the failed child's head.
  const suffixed = running('x-2', { key: 'k1', status: 'idle' as const, startedAt: null, failed: true });
  const refusal = failedLabelRefusal([suffixed], 'x');
  expect(refusal).toContain('«x» holds a failed child');
  expect(refusal).toContain('tell x-2 continue'); // the child's ACTUAL label
  // A start whose base is another word suffixes normally: no failed child holds y or y-2.
  expect(failedLabelRefusal([suffixed], 'y')).toBeNull();
  // A label that only shares the prefix is its own label, never the base's.
  expect(failedLabelRefusal([running('x-2-extra', { key: 'k2', status: 'idle' as const, startedAt: null, failed: true })], 'x')).toBeNull();
  // Several failed children over the base: the first in listing order answers.
  const second = running('x-3', { key: 'k3', status: 'idle' as const, startedAt: null, failed: true });
  expect(failedLabelRefusal([second, suffixed], 'x')).toContain('tell x-3 continue');
  // A non-failed child of a suffixed label keeps the suffixing: no refusal.
  expect(failedLabelRefusal([running('x-2', { key: 'k4', status: 'idle' as const, startedAt: null, resting: true })], 'x')).toBeNull();
});

test('list all shows every row and no summary line', () => {
  const text = subagentListing(
    [running('w', { startedAt: 0 }), { key: 'kr', label: 'rester', kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null, resting: true, answered: true }],
    [],
    5_000,
    { all: true },
  );
  expect(text.split('\n')).toEqual(['1 · w · working · 5s', '2 · rester · answered']);
});

test('no resting children -> no summary line in either form', () => {
  const children = [running('w', { startedAt: 0 }), { key: 'ks', label: 's', kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null }];
  const collapsed = subagentListing(children, [], 5_000);
  expect(collapsed).toBe(subagentListing(children, [], 5_000, { all: true }));
  expect(collapsed.split('\n')).toEqual(['1 · w · working · 5s', '2 · s · sleeping']);
});

test('parse: bare /subagent lists collapsed; /subagent list all sets all', () => {
  expect(parseSubagentLine('')).toEqual({ kind: 'list' });
  expect(parseSubagentLine('  list  ')).toEqual({ kind: 'list' });
  expect(parseSubagentLine('list all')).toEqual({ kind: 'list', all: true });
  expect(parseSubagentLine('LIST ALL')).toEqual({ kind: 'list', all: true });
  // `all` alone is a prompt, not a verb; so is `list` with more words after it.
  expect(parseSubagentLine('all')).toMatchObject({ kind: 'start', prompt: 'all' });
  expect(parseSubagentLine('list the files')).toMatchObject({ kind: 'start', prompt: 'list the files' });
});

test('the collapsed line follows the audience: the person names list all, the model names label reach', () => {
  const resting = (label: string) => ({ key: `k${label}`, label, kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null, resting: true });
  const children = [resting('a'), resting('b')];
  expect(subagentListing(children, [], 5_000)).toBe('◦ 2 children resting — list all to show them');
  expect(subagentListing(children, [], 5_000, { forModel: true })).toBe('◦ 2 children resting (tell and close still reach them by label)');
});

test('a hidden resting child stays reachable by label', () => {
  const children = [running('w', { startedAt: 0 }), { key: 'kr', label: 'rester', kind: 'subagent' as const, status: 'idle' as const, startedAt: null, until: null, resting: true }];
  const listed = ['w']; // the labels the collapsed listing printed
  // A label resolves against the live children, the listing notwithstanding.
  expect(tellTargetIndex(children, 'rester', listed)).toEqual({ at: 1 });
  expect(stopTargetIndex(children, 'rester', listed)).toBe(1);
  expect(closeTargetIndex(children, 'rester', listed)).toBe(1);
  // A number names a listed row only: 2 was never printed.
  expect(stopTargetIndex(children, '2', listed)).toBe(-1);
  expect(tellTargetIndex(children, '2', listed)).toBeNull();
  expect(closeTargetIndex(children, '2', listed)).toBe(-1);
  expect(stopTargetIndex(children, '1', listed)).toBe(0);
  // After `list all` drew every row, its numbers reach the resting child too.
  expect(stopTargetIndex(children, '2', ['w', 'rester'])).toBe(1);
  expect(tellTargetIndex(children, '2', ['w', 'rester'])).toEqual({ at: 1 });
});

test('`tell` as the first word is the tell command: a target, then the message with its spacing kept; either missing is the usage', () => {
  expect(parseSubagentLine('tell 2  and  more\nlines')).toEqual({ kind: 'tell', target: '2', text: 'and  more\nlines' });
  expect(parseSubagentLine('TELL worker  hi')).toEqual({ kind: 'tell', target: 'worker', text: 'hi' });
  expect(parseSubagentLine('tell worker')).toMatchObject({ kind: 'error' });
  expect(parseSubagentLine('tell')).toMatchObject({ kind: 'error' });
  expect(parseSubagentLine('tell   ')).toMatchObject({ kind: 'error' });
  // After a flag it is a prompt word like any other.
  expect(parseSubagentLine('--auto tell the story')).toMatchObject({ kind: 'start', prompt: 'tell the story' });
  expect(parseSubagentLine('telling the story')).toMatchObject({ kind: 'start' });
});

test('a tell names a child by the number the listing gave it or by its name; a name two children answer to is refused with their numbers', () => {
  const child = (label: string, status: 'working' | 'idle' = 'idle') => ({ key: `k${label}`, label, kind: 'subagent' as const, status, startedAt: null, until: null });
  const running = [child('alpha'), child('beta', 'working'), child('alpha')];
  expect(tellTargetIndex(running, 'beta', null)).toEqual({ at: 1 });
  expect(tellTargetIndex(running, 'BETA', null)).toEqual({ at: 1 });
  expect(tellTargetIndex(running, 'alpha', null)).toEqual({ many: [1, 3] });
  expect(tellTargetIndex(running, 'nobody', null)).toBeNull();
  // A number is read against the listing the person saw, not the live order.
  expect(tellTargetIndex(running, '2', ['gone', 'beta'])).toEqual({ at: 1 });
  expect(tellTargetIndex(running, '1', ['gone', 'beta'])).toBeNull();
  // A number names the row it was printed on, never the name's several rows.
  expect(tellTargetIndex(running, '1', ['alpha'])).toEqual({ at: 0 });
  expect(tellTargetIndex(running, '2', null)).toBeNull();
  expect(tellTargetIndex(running, '9', ['beta'])).toBeNull();
});

test('labels that repeat: a number names exactly the listed row, stop and tell alike', () => {
  const list = [running('dup'), running('dup', { kind: 'task' })];
  const listed = ['dup', 'dup'];
  expect(stopTargetIndex(list, '1', listed)).toBe(0);
  expect(stopTargetIndex(list, '2', listed)).toBe(1);
  expect(tellTargetIndex(list, '1', listed)).toEqual({ at: 0 });
  expect(tellTargetIndex(list, '2', listed)).toEqual({ at: 1 });
  // Case does not matter to a tell's number, and a row between the repeats does not shift them.
  const mixed = [running('Dup'), running('other'), running('dup')];
  expect(tellTargetIndex(mixed, '3', ['Dup', 'other', 'dup'])).toEqual({ at: 2 });
  expect(stopTargetIndex(mixed, '3', ['Dup', 'other', 'dup'])).toBe(2);
  // A repeat that ended since leaves its number unanswered.
  expect(stopTargetIndex([running('dup')], '2', listed)).toBe(-1);
  expect(tellTargetIndex([running('dup')], '2', listed)).toBeNull();
  // A name that several answer to is still refused with their numbers.
  expect(tellTargetIndex(list, 'dup', listed)).toEqual({ many: [1, 2] });
  // A label made of digits is read as a number.
  expect(tellTargetIndex([running('2024')], '2024', ['2024'])).toBeNull();
});

test('a first word starting with @ names an agent: @ alone lists them, @name carries the rest of the line', () => {
  expect(parseSubagentLine('@')).toEqual({ kind: 'agents' });
  expect(parseSubagentLine('  @  ')).toEqual({ kind: 'agents' });
  expect(parseSubagentLine('@new-ticket PRICE-512 fix the export')).toEqual({ kind: 'agent', name: 'new-ticket', args: 'PRICE-512 fix the export', withContext: false, auto: false });
  expect(parseSubagentLine('@x')).toEqual({ kind: 'agent', name: 'x', args: '', withContext: false, auto: false });
  // The flags come right after the name and are not part of the arguments.
  expect(parseSubagentLine('@x --with-context --auto T-1 go')).toEqual({ kind: 'agent', name: 'x', args: 'T-1 go', withContext: true, auto: true });
  // Only as the first word.
  expect(parseSubagentLine('mail @bob')).toMatchObject({ kind: 'start', prompt: 'mail @bob' });
});

test('the agent listing: each agent with parameters and source, shadowed marked, errors as path:line, the unread project said', () => {
  const agent = (id: string, over = {}) => ({ id, name: id.split('/').pop()!, description: `does ${id}`, params: [], tools: null, skills: [], auto: 'ask' as const, writes: null, onAsk: [], body: 'b', path: `/a/${id}.md`, source: { kind: 'person' as const }, hash: 'h', ...over });
  const text = agentListing({
    agents: [agent('plain'), agent('tk/job', { params: [{ name: 'ticket', optional: false }, { name: 'branch', optional: true }], source: { kind: 'plugin', plugin: 'tk' } })],
    shadowed: [agent('dup')],
    failed: [],
    errors: [{ path: '/a/bad.md', line: 4, message: 'unknown key "tool"' }],
    projectRead: false,
    projectDir: null,
    personDir: '/p',
  });
  expect(text).toContain('- @plain — does plain · person');
  expect(text).toContain('- @tk/job — does tk/job · <ticket> [branch] · plugin tk');
  expect(text).toContain('- @dup — does dup · person (shadowed by the project\'s agent of this name)');
  expect(text).toContain('- /a/bad.md:4: unknown key "tool"');
  expect(text).toContain('the project\'s agents are not read — shell.roots is not set');
  expect(agentListing({ agents: [], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '/p' })).toBe('no agents found');
});

test('the listing and the completion mark each agent: recorded, unrecorded or changed since recorded', () => {
  const agent = (id: string) => ({ id, name: id, description: `does ${id}`, params: [], tools: null, skills: [], auto: 'ask' as const, writes: null, onAsk: [], body: 'b', path: `/a/${id}.md`, source: { kind: 'person' as const }, hash: 'h' });
  const found = { agents: [agent('ok'), agent('new'), agent('edited')], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '/p' };
  const standing = (a: { id: string }) => (a.id === 'ok' ? 'recorded' : a.id === 'new' ? 'unrecorded' : 'changed') as 'recorded' | 'unrecorded' | 'changed';
  const text = agentListing(found, standing);
  expect(text).toContain('- @ok — does ok · person · recorded');
  expect(text).toContain('- @new — does new · person · unrecorded — the model cannot start it until you start it once');
  expect(text).toContain('- @edited — does edited · person · changed since recorded — the model cannot start it until you start it once');
  expect(agentCompletions(found, standing)).toEqual([
    { value: '@ok', label: 'does ok' },
    { value: '@new', label: 'does new · unrecorded' },
    { value: '@edited', label: 'does edited · changed since recorded' },
  ]);
});
