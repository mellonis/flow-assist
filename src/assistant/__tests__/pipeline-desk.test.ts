import { expect, test } from 'bun:test';
import { deskGroups, deskRows, deskStep, openDesk, type DeskData, type DeskKey, type DeskState } from '../pipeline-desk.ts';
import type { ArgSpec, PipelineEntry, PipelineOrigin } from '../pipeline-defs.ts';
import type { ScheduleEntryRow } from '../schedule-file.ts';
import type { RunRow, TriggerRow } from '../../server/protocol.ts';

const personOrigin = (name: string): PipelineOrigin => ({ kind: 'person', path: `/state/pipelines/${name}.yaml` });

function pipe(name: string, opts: {
  agent?: string;
  disabled?: boolean;
  broken?: string;
  origin?: PipelineOrigin;
  args?: Record<string, ArgSpec>;
} = {}): PipelineEntry {
  const agent = opts.agent ?? 'helper';
  if (opts.broken !== undefined) return { name, agent, broken: opts.broken };
  return {
    name,
    agent,
    def: {
      name,
      agent,
      args: opts.args ?? {},
      allow: '*',
      disabled: opts.disabled === true,
      origin: opts.origin ?? personOrigin(name),
    },
  };
}

const sched = (id: string, pipeline: string, opts: Partial<ScheduleEntryRow> = {}): ScheduleEntryRow => ({
  id,
  pipeline,
  origin: { kind: 'person', path: '/state/schedules.yaml' },
  ...opts,
});

const trigger = (rule: string, pipelines: string[], opts: Partial<TriggerRow> = {}): TriggerRow => ({
  rule,
  pipelines,
  paused: false,
  ...opts,
});

const run = (pipeline: string, startedAt: string, opts: Partial<RunRow> = {}): RunRow => ({
  sourceKey: 'person',
  dedupeKey: `${pipeline}:${startedAt}:${opts.sourceKey ?? 'person'}`,
  startedAt,
  verdict: 'outcome',
  outcomeStatus: 'done',
  deferrals: [],
  pipeline,
  ...opts,
});

const dataOf = (over: Partial<DeskData> = {}): DeskData => ({ pipelines: [], schedules: [], triggers: [], runs: {}, ...over });

const step = (state: DeskState, key: DeskKey, data: DeskData) => deskStep(state, key, data);
const typeText = (state: DeskState, text: string, data: DeskData): DeskState =>
  [...text].reduce((s, ch) => step(s, { char: ch }, data).state, state);

test('Tab scopes on/off/all and groups by project with the current first', () => {
  const current = '/work/beta';
  const alpha = '/work/alpha';
  const data = dataOf({
    project: current,
    pipelines: [
      pipe('global-pipe', { origin: { kind: 'plugin', path: '/plugins/ops/pipelines/global-pipe.yaml', plugin: 'ops' } }),
      pipe('alpha-pipe', { origin: { kind: 'project', path: `${alpha}/.flow-assist/pipelines/alpha-pipe.yaml` } }),
      pipe('beta-pipe', { origin: { kind: 'project', path: `${current}/.flow-assist/pipelines/beta-pipe.yaml` } }),
      pipe('beta-off', { disabled: true, origin: { kind: 'project', path: `${current}/.flow-assist/pipelines/beta-off.yaml` } }),
    ],
  });
  const start = openDesk('pipelines', data);
  expect(start.scope).toBe('on');
  // Grouped by project — the current project first, the other projects next, the
  // person/plugin ones last.
  expect(deskGroups(start, data).map((g) => g.project)).toEqual([current, alpha, null]);
  expect(deskGroups(start, data).map((g) => g.rows.map((r) => r.id))).toEqual([
    ['beta-pipe'],
    ['alpha-pipe'],
    ['global-pipe'],
  ]);
  // The scope filters the grouped rows.
  expect(deskRows(start, data).map((r) => r.id)).toEqual(['beta-pipe', 'alpha-pipe', 'global-pipe']);
  const off = step(start, 'tab', data);
  expect(off.state.scope).toBe('off');
  expect(deskRows(off.state, data).map((r) => r.id)).toEqual(['beta-off']);
  const all = step(off.state, 'tab', data);
  expect(all.state.scope).toBe('all');
  expect(deskRows(all.state, data).map((r) => r.id)).toEqual(['beta-pipe', 'beta-off', 'alpha-pipe', 'global-pipe']);
  const back = step(all.state, 'tab', data);
  expect(back.state.scope).toBe('on');
  // Without `project` in the data the current project is the one the project-level
  // definitions came from.
  const inferred = dataOf({ pipelines: data.pipelines.filter((p) => p.name !== 'alpha-pipe') });
  expect(deskGroups(openDesk('pipelines', inferred), inferred).map((g) => g.project)).toEqual([current, null]);
  // Schedules and triggers group by their own project field.
  const mixed = dataOf({
    project: current,
    schedules: [
      sched('s-alpha', 'alpha-pipe', { project: alpha, every: '1h' }),
      sched('s-beta', 'beta-pipe', { project: current, every: '1h' }),
    ],
  });
  expect(deskGroups(openDesk('schedules', mixed), mixed).map((g) => g.project)).toEqual([current, alpha]);
  const trg = dataOf({
    project: current,
    triggers: [
      trigger('build', ['beta-pipe'], { project: current }),
      trigger('deploy', ['alpha-pipe'], { project: alpha }),
    ],
  });
  expect(deskGroups(openDesk('triggers', trg), trg).map((g) => g.project)).toEqual([current, alpha]);
});

test('the filter narrows rows on every keystroke and Esc clears it before closing', () => {
  const data = dataOf({ pipelines: [pipe('release-notes'), pipe('beta'), pipe('bravo')] });
  const start = openDesk('pipelines', data);
  expect(deskRows(start, data).length).toBe(3);

  let r = step(start, { char: 'b' }, data);
  expect(r.intent).toBeUndefined();
  expect(r.state.filter).toBe('b');
  expect(deskRows(r.state, data).map((row) => row.id)).toEqual(['beta', 'bravo']);

  r = step(r.state, { char: 'e' }, data);
  expect(deskRows(r.state, data).map((row) => row.id)).toEqual(['beta']);

  r = step(r.state, { char: 'z' }, data);
  expect(r.state.filter).toBe('bez');
  expect(deskRows(r.state, data)).toEqual([]);
  expect(r.state.notice).toContain('no rows match');

  // Esc clears the filter and leaves the desk open.
  r = step(r.state, 'escape', data);
  expect(r.intent).toBeUndefined();
  expect(r.state.filter).toBe('');
  expect(deskRows(r.state, data).length).toBe(3);

  // A second Esc closes the desk.
  r = step(r.state, 'escape', data);
  expect(r.intent).toEqual({ kind: 'close' });

  // Backspace edits the filter as well.
  const back = step({ ...start, filter: 'be' }, 'backspace', data);
  expect(back.state.filter).toBe('b');
});

test('an empty tab says what makes one; an empty scope says N off', () => {
  const empty = dataOf();
  expect(openDesk('pipelines', empty).notice).toBe('no pipelines yet — ^N makes one');
  expect(openDesk('schedules', empty).notice).toBe('no schedule entries');
  expect(openDesk('triggers', empty).notice).toBe('no bindings — a rule is bound in your config under triggers');

  const data = dataOf({ pipelines: [pipe('one', { disabled: true }), pipe('two', { disabled: true })] });
  const start = openDesk('pipelines', data);
  expect(deskRows(start, data)).toEqual([]);
  expect(start.notice).toBe('2 off — Tab shows all');
  const off = step(start, 'tab', data);
  expect(off.state.scope).toBe('off');
  expect(deskRows(off.state, data).map((r) => r.id)).toEqual(['one', 'two']);
  expect(off.state.notice).toBe('');

  // A tab with rows all filtered out says so.
  const oneSched = dataOf({ schedules: [sched('s1', 'one', { every: '1h' })] });
  const filtered = typeText(openDesk('schedules', oneSched), 'zzz', oneSched);
  expect(filtered.notice).toContain('no rows match');
});

test('e/p on a pipeline disabled in its file refuses and says off in the file', () => {
  const data = dataOf({ pipelines: [pipe('release', { disabled: true })] });
  const list = openDesk('pipelines', data);
  const offScope = step(list, 'tab', data).state;
  const e = step(offScope, 'e', data);
  expect(e.intent).toBeUndefined();
  expect(e.state.notice).toContain('off in the file');
  const p = step(offScope, 'p', data);
  expect(p.intent).toBeUndefined();
  expect(p.state.notice).toContain('off in the file');

  // The person's own list turns a pipeline off and on; a toggle names the row.
  const onData = dataOf({ pipelines: [pipe('nightly')] });
  const pOn = step(openDesk('pipelines', onData), 'p', onData);
  expect(pOn.intent).toEqual({ kind: 'toggle', tab: 'pipelines', id: 'nightly', on: false });
  const personOff = dataOf({ pipelines: [pipe('nightly')], disabled: { pipelines: ['nightly'] } });
  expect(deskRows(openDesk('pipelines', personOff), personOff)).toEqual([]);
  const pList = step(openDesk('pipelines', personOff), 'tab', personOff).state;
  expect(deskRows(pList, personOff)[0]?.off).toBe('you');
  const ePerson = step(pList, 'e', personOff);
  expect(ePerson.intent).toEqual({ kind: 'toggle', tab: 'pipelines', id: 'nightly', on: true });

  // A schedule entry the file turned off says so too.
  const schData = dataOf({ schedules: [sched('off-entry', 'nightly', { every: '1h', enabled: false })] });
  const schOff = step(openDesk('schedules', schData), 'tab', schData).state;
  const schE = step(schOff, 'e', schData);
  expect(schE.intent).toBeUndefined();
  expect(schE.state.notice).toContain('off in the file');
});

test('^X ^X on an entry outside the person files refuses with the file to edit', () => {
  const sharedPath = '/work/alpha/.flow-assist/pipelines/shared.yaml';
  const sharedData = dataOf({
    pipelines: [pipe('shared', { origin: { kind: 'project', path: sharedPath } })],
  });
  const start = openDesk('pipelines', sharedData);
  const armed = step(start, 'remove', sharedData);
  expect(armed.intent).toBeUndefined();
  expect(armed.state.armed).toBe('shared');
  expect(armed.state.notice).toContain('again to remove');
  const refused = step(armed.state, 'remove', sharedData);
  expect(refused.intent).toBeUndefined();
  expect(refused.state.notice).toContain(sharedPath);
  expect(refused.state.armed).toBeUndefined();

  // Another key disarms the first press.
  const disarmed = step(armed.state, 'down', sharedData);
  expect(disarmed.state.armed).toBeUndefined();

  // A person's own definition is removed; a plugin's refuses with its file.
  const mine = dataOf({ pipelines: [pipe('mine')] });
  const mineArmed = step(openDesk('pipelines', mine), 'remove', mine).state;
  const mineRemoved = step(mineArmed, 'remove', mine);
  expect(mineRemoved.intent).toEqual({ kind: 'remove', tab: 'pipelines', id: 'mine' });

  const pluginPath = '/plugins/ops/pipelines/ops-pipe.yaml';
  const plugin = dataOf({ pipelines: [pipe('ops-pipe', { origin: { kind: 'plugin', path: pluginPath, plugin: 'ops' } })] });
  const pluginArmed = step(openDesk('pipelines', plugin), 'remove', plugin).state;
  const pluginRefused = step(pluginArmed, 'remove', plugin);
  expect(pluginRefused.intent).toBeUndefined();
  expect(pluginRefused.state.notice).toContain(pluginPath);

  // A schedule entry in another file refuses naming that file; the binding in the
  // person's config is removed.
  const foreign = {
    ...sched('s1', 'mine'),
    origin: { kind: 'project', path: '/work/team/schedules.yaml' },
  } as unknown as ScheduleEntryRow;
  const schData = dataOf({ schedules: [foreign] });
  const schArmed = step(openDesk('schedules', schData), 'remove', schData).state;
  const schRefused = step(schArmed, 'remove', schData);
  expect(schRefused.intent).toBeUndefined();
  expect(schRefused.state.notice).toContain('/work/team/schedules.yaml');

  const trgData = dataOf({ triggers: [trigger('build', ['mine'])] });
  const trgArmed = step(openDesk('triggers', trgData), 'remove', trgData).state;
  const trgRemoved = step(trgArmed, 'remove', trgData);
  expect(trgRemoved.intent).toEqual({ kind: 'remove', tab: 'triggers', id: 'build' });

  // A binding cannot be made from the desk; pipelines and schedules ask for a new one.
  const newTrg = step(openDesk('triggers', trgData), 'new', trgData);
  expect(newTrg.intent).toBeUndefined();
  expect(newTrg.state.notice).toContain('triggers');
  expect(step(openDesk('pipelines', mine), 'new', mine).intent).toEqual({ kind: 'new', tab: 'pipelines' });
  const emptyData = dataOf();
  expect(step(openDesk('schedules', emptyData), 'new', emptyData).intent).toEqual({ kind: 'new', tab: 'schedules' });
});

test('r on a ledger row re-runs with the same args; on a schedule row runs its pipeline', () => {
  const withParams = run('release', '2027-01-02T09:00:00.000Z', {
    sourceKey: 'schedule:daily',
    params: { topic: 'news', count: '3' },
    sessionId: 'sess-1',
  });
  const data = dataOf({
    pipelines: [pipe('release', { args: { topic: { type: 'string' } } })],
    schedules: [sched('daily', 'release', { cron: '0 9 * * *', timezone: 'UTC', nextAt: '2027-01-03T09:00:00.000Z' })],
    runs: { release: [withParams] },
  });
  // Enter on the pipeline opens its detail; its last runs are ledger rows.
  let s = openDesk('pipelines', data);
  const opened = step(s, 'enter', data);
  expect(opened.intent).toBeUndefined();
  expect(opened.state.open?.id).toBe('release');
  s = opened.state;
  const ledger = deskRows(s, data);
  expect(ledger).toHaveLength(1);
  expect(ledger[0]?.runs?.[0]).toBe(withParams);
  // r on the ledger row re-runs with the row's own params.
  expect(step(s, 'r', data).intent).toEqual({ kind: 'runAgain', row: withParams });
  // Enter on the ledger row opens its session when it has one.
  expect(step(s, 'enter', data).intent).toEqual({ kind: 'openSession', sessionId: 'sess-1' });

  // A ledger row with no recorded args refuses r, and one with no session says so.
  const bare = run('release', '2027-01-01T09:00:00.000Z', { sourceKey: 'person' });
  const bareData = dataOf({ pipelines: [pipe('release')], runs: { release: [bare] } });
  const bareOpen = step(openDesk('pipelines', bareData), 'enter', bareData).state;
  const bareR = step(bareOpen, 'r', bareData);
  expect(bareR.intent).toBeUndefined();
  expect(bareR.state.notice).toBe('no args recorded');
  const gone = step(bareOpen, 'enter', bareData);
  expect(gone.intent).toBeUndefined();
  expect(gone.state.notice).toBe('session gone');

  // r on a schedule row runs the pipeline the entry starts.
  const schData = dataOf({ pipelines: [pipe('release')], schedules: [sched('daily', 'release', { every: '1h' })] });
  expect(step(openDesk('schedules', schData), 'r', schData).intent).toEqual({ kind: 'run', pipeline: 'release' });
  // r on a trigger binding runs its pipeline (the first one it names).
  const trgData = dataOf({ pipelines: [pipe('release')], triggers: [trigger('deploy', ['release'])] });
  expect(step(openDesk('triggers', trgData), 'r', trgData).intent).toEqual({ kind: 'run', pipeline: 'release' });

  // Escape leaves the detail before closing.
  const back = step(s, 'escape', data);
  expect(back.intent).toBeUndefined();
  expect(back.state.open).toBeUndefined();
  expect(deskRows(back.state, data).map((r) => r.id)).toEqual(['release']);
});

test('the last outcome of a pipeline is its newest run across every door', () => {
  const data = dataOf({
    pipelines: [pipe('release', { agent: 'writer', args: { topic: { type: 'string' } } })],
    schedules: [
      sched('late', 'release', { every: '1h', nextAt: '2027-01-01T12:00:00.000Z' }),
      sched('early', 'release', { cron: '0 9 * * *', timezone: 'UTC', nextAt: '2027-01-01T09:00:00.000Z' }),
      sched('paused', 'release', { every: '2h', nextAt: '2027-01-01T06:00:00.000Z', off: 'you' }),
    ],
    runs: {
      release: [
        run('release', '2027-01-01T08:00:00.000Z', { sourceKey: 'person', outcomeStatus: 'done' }),
        run('release', '2027-01-02T08:00:00.000Z', { sourceKey: 'event:ops:build', outcomeStatus: 'failed' }),
        run('release', '2027-01-01T12:00:00.000Z', { sourceKey: 'schedule:late', outcomeStatus: 'done' }),
      ],
    },
  });
  const row = deskRows(openDesk('pipelines', data), data)[0]!;
  expect(row.label).toBe('release');
  expect(row.detail).toContain('agent: writer');
  expect(row.detail).toContain('args: 1');
  // Next run counts the schedules the desk read, skipping a paused one.
  expect(row.nextAt).toBe('2027-01-01T09:00:00.000Z');
  expect(row.detail).toContain('next run: 2027-01-01T09:00:00.000Z');
  // The newest run across every door wins, with its trigger.
  const lastLine = row.detail.find((line) => line.startsWith('last outcome:'))!;
  expect(lastLine).toContain('failed');
  expect(lastLine).toContain('event ops/build');
  expect(row.runs?.map((r) => r.startedAt)).toEqual([
    '2027-01-02T08:00:00.000Z',
    '2027-01-01T12:00:00.000Z',
    '2027-01-01T08:00:00.000Z',
  ]);
});

test('pure: deskRows and deskStep leave their inputs alone and keep the cursor on a row', () => {
  const data = dataOf({
    project: '/work/beta',
    pipelines: [
      pipe('alpha-pipe', { origin: { kind: 'project', path: '/work/alpha/.flow-assist/pipelines/alpha-pipe.yaml' } }),
      pipe('beta-pipe', { origin: { kind: 'project', path: '/work/beta/.flow-assist/pipelines/beta-pipe.yaml' } }),
    ],
    schedules: [sched('daily', 'beta-pipe', { every: '1h', nextAt: '2027-01-01T09:00:00.000Z' })],
    triggers: [trigger('build', ['beta-pipe'])],
    runs: { 'beta-pipe': [run('beta-pipe', '2027-01-01T00:00:00.000Z', { sourceKey: 'schedule:daily', params: { topic: 'a' } })] },
  });
  const snapshot = JSON.stringify(data);
  let s = openDesk('pipelines', data);
  deskRows(s, data);
  s = step(s, 'down', data).state;
  s = step(s, 'tab', data).state;
  s = step(s, 'tab', data).state;
  s = step(s, 'enter', data).state;
  deskRows(s, data);
  s = step(s, 'escape', data).state;
  s = step(s, 'remove', data).state;
  s = step(s, 'down', data).state;
  expect(JSON.stringify(data)).toBe(snapshot);

  // Moving down stops at the last row; a shrinking list clamps the cursor.
  const three = dataOf({ pipelines: [pipe('one'), pipe('two'), pipe('three')] });
  let c = openDesk('pipelines', three);
  for (let i = 0; i < 10; i += 1) c = step(c, 'down', three).state;
  expect(c.cursor).toBe(2);
  const shrunk = step(c, { char: 't' }, three).state;
  expect(shrunk.cursor).toBeLessThan(deskRows(shrunk, three).length);
  const clamped = step(c, 'down', dataOf({ pipelines: [pipe('one')] }));
  expect(clamped.state.cursor).toBe(0);
});
