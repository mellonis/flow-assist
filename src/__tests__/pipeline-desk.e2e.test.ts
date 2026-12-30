// The pipeline desk, end to end: `P` opens it on the Pipelines tab, the drawn frame
// carries the three tab labels and the rows, the three list commands land on their tab,
// and Enter on a ledger row of a pipeline opens the run's session. The real app on the
// scripted model; the frames are what the person reads.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.ts';
import { personPipelinesDir, writePersonPipeline } from '../assistant/pipeline-defs.ts';
import { readRuns } from '../assistant/runs-ledger.ts';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';

// The files a test writes into the host's state directory, removed when it ends: the
// state directory is the process's, shared with every test of the shard.
const written: string[] = [];
afterEach(() => { for (const f of written.splice(0)) fs.rmSync(f, { force: true }); });

function agentFile(name: string): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\nTidy the workspace and report what changed.\n`);
  written.push(file);
}

function pipeline(name: string, agent: string, description = 'the desk e2e pipeline'): string {
  writePersonPipeline(name, { agent, description });
  const file = path.join(personPipelinesDir(), `${name}.yaml`);
  written.push(file);
  return file;
}

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const flat = (s: string) => s.replace(/[\s│╭╮╰╯─]+/g, '');

test('P opens the desk on the Pipelines tab; an empty tab says what makes one', async () => {
  const ui = await bootApp(new ScriptedModel(), 120, 32);
  // The chat is closed: the capital acts where the field would not type it, and brings
  // the chat back with the desk up in it.
  await ui.press('P');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Desk'), 600, 'the desk open');
  const frame = frameOf(ui);
  expect(frame).toContain('Pipelines');
  expect(frame).toContain('Schedules');
  expect(frame).toContain('Triggers');
  expect(frame).toContain('Flow Assist · Desk · on · 0');
  expect(flat(frame)).toContain(flat('no pipelines yet — ^N makes one'));
  ui.app.unmount();
}, 20_000);

test('the frame carries the three tab labels and the first row; the list commands land on their tab', async () => {
  agentFile('desk-agent');
  pipeline('desk-demo', 'desk-agent');
  const ui = await bootApp(new ScriptedModel(), 120, 32);
  await ui.press('P');
  await settleUntil(() => frameOf(ui).includes('desk-demo'), 600, 'the desk rows');
  const frame = frameOf(ui);
  // The three tab labels, each with what its tab holds; the active tab is Pipelines.
  expect(frame).toContain('Pipelines (1)');
  expect(frame).toContain('Schedules (0)');
  expect(frame).toContain('Triggers (0)');
  expect(frame).toContain('Flow Assist · Desk · on · 1');
  // The first row: the cursor's mark, the name and the facts the row says.
  expect(frame).toContain('› desk-demo');
  expect(frame).toContain('agent: desk-agent');
  // The hint row names the keys by their glyphs, never by a letter written here.
  expect(frame).toContain('⏎ detail');
  // Esc closes the desk; the chat's field takes the list commands.
  await ui.press('escape');
  await settleUntil(() => !frameOf(ui).includes('Flow Assist · Desk'), 100, 'the desk closed');
  await ui.type('/schedule list');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Desk'), 600, 'the desk on Schedules');
  expect(flat(frameOf(ui))).toContain(flat('no schedule entries'));
  await ui.press('escape');
  await settleUntil(() => !frameOf(ui).includes('Flow Assist · Desk'), 100, 'the desk closed');
  await ui.type('/triggers list');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Desk'), 600, 'the desk on Triggers');
  expect(flat(frameOf(ui))).toContain(flat('no bindings — a rule is bound in your config under triggers'));
  await ui.press('escape');
  await settleUntil(() => !frameOf(ui).includes('Flow Assist · Desk'), 100, 'the desk closed');
  await ui.type('/pipeline list');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('› desk-demo'), 600, 'the desk on Pipelines');
  expect(frameOf(ui)).toContain('Flow Assist · Desk · on · 1');
  ui.app.unmount();
}, 30_000);

test('^X ^X on a person pipeline removes its file through the daemon and says so', async () => {
  agentFile('desk-agent');
  const file = pipeline('desk-remove', 'desk-agent');
  const ui = await bootApp(new ScriptedModel(), 120, 32);
  const chord = async (name: string) => { ui.backend.press({ name, ctrl: true }); await settle(); };
  await ui.press('P');
  await settleUntil(() => frameOf(ui).includes('› desk-remove'), 600, 'the desk rows');
  // One `^X` arms the row and names it; nothing is removed yet.
  await chord('x');
  expect(flat(frameOf(ui))).toContain(flat('^x again to remove desk-remove'));
  expect(fs.existsSync(file)).toBe(true);
  // The second `^X` removes the person's own file through the daemon's verb.
  await chord('x');
  await settleUntil(() => frameOf(ui).includes('removed pipeline desk-remove'), 600, 'the removal');
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).not.toContain('› desk-remove');
  ui.app.unmount();
}, 20_000);

test('^N asks a name in the desk and Enter writes the stub definition the person edits', async () => {
  const ui = await bootApp(new ScriptedModel(), 120, 32);
  const chord = async (name: string) => { ui.backend.press({ name, ctrl: true }); await settle(); };
  const file = path.join(personPipelinesDir(), 'desk-fresh.yaml');
  written.push(file);
  await ui.press('P');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Desk'), 600, 'the desk open');
  // `^N` opens the name field; the typed name is the pipeline's.
  await chord('n');
  await settleUntil(() => frameOf(ui).includes('name ❯'), 100, 'the name prompt');
  expect(frameOf(ui)).toContain('Flow Assist · Desk · Pipelines · new pipeline');
  expect(frameOf(ui)).toContain('⏎ make · Esc cancel');
  await ui.type('desk-fresh');
  await settleUntil(() => frameOf(ui).includes('name ❯ desk-fresh'), 100, 'the name typed');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('added pipeline desk-fresh'), 600, 'the new pipeline');
  // The file is on disk with the stub the person edits, and the desk's row names it.
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('agent: desk-fresh');
  expect(text).toContain('allow: []');
  expect(flat(frameOf(ui))).toContain(flat(`added pipeline desk-fresh — edit`));
  expect(frameOf(ui)).toContain('› desk-fresh');
  // A second `^N` of the same name is refused with the file, and the file is untouched.
  await chord('n');
  await settleUntil(() => frameOf(ui).includes('name ❯'), 100, 'the name prompt again');
  await ui.type('desk-fresh');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('already exists'), 600, 'the refusal');
  expect(flat(frameOf(ui))).toContain(flat(`${file} already exists`));
  expect(fs.readFileSync(file, 'utf8')).toBe(text);
  ui.app.unmount();
}, 20_000);

test('Enter on a pipeline opens its detail; Enter on a ledger row opens the run\'s session', async () => {
  agentFile('desk-agent');
  pipeline('desk-demo', 'desk-agent', 'the desk e2e pipeline');
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'desk run declared' } }],
    [{ text: 'Desk done.' }],
  );
  const ui = await bootApp(model, 120, 32);
  await ui.press('F');
  await ui.type('/pipeline run desk-demo');
  await ui.press('return');
  await settleUntil(() => readRuns('person').some((r) => r.pipeline === 'desk-demo' && r.sessionId !== undefined), { ms: 15_000 }, 'the run in the ledger');
  // The chat closed: the capital opens the desk with the pipeline's row.
  await ui.press('escape', 'escape');
  await ui.press('P');
  await settleUntil(() => frameOf(ui).includes('› desk-demo'), 600, 'the desk with the pipeline');
  // Enter on the pipeline row: the detail panel, from `pipelineDetail`, over its runs.
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('allow:'), 600, 'the detail panel');
  const detail = frameOf(ui);
  expect(detail).toContain('description: the desk e2e pipeline');
  expect(detail).toContain('agent: desk-agent');
  expect(detail).toContain('state: on');
  expect(detail).toContain('schedules: none');
  expect(detail).toContain('bindings: none');
  expect(detail).toContain('done — you');
  // The ledger row carries a session, so ⏎ open is offered; the run had no args, so
  // `r run again` — which would refuse `no args recorded` — is not.
  expect(detail).toContain('⏎ open');
  expect(detail).not.toContain('r run again');
  // Enter on the ledger row: the run's own session is opened in the chat.
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Desk done.'), 1200, 'the run\'s session');
  expect(frameOf(ui)).not.toContain('Flow Assist · Desk');
  ui.app.unmount();
}, 30_000);
