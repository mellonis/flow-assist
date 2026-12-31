// The client projection pins: the chat's skill and agent listings and runs read the
// daemon's `loadedList` answer — a per-conversation cache behind the synchronous menus,
// a fresh fetch at every run — and the screen scans nothing itself. The real app on the
// scripted model: its brain client is `LocalBrainClient`, so these pins ride the wire's
// in-process transport (the socket's own parity is pinned by the brain-daemon rig).
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentTrustPath, recordSkillLoad, skillTrusted } from '../assistant/agent-trust.ts';
import { loadSkillFresh } from '../assistant/skill-file.ts';
import { hostStateDir } from '../config/load.ts';
import { HOST_API } from '../version.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil, type RecordedRequest } from './helpers/scripted';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(agentTrustPath(), { force: true });
});

const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const doc = (description: string, body = 'do it') => `---\ndescription: ${description}\n---\n${body}\n`;
type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }

// The world: one plugin offering a skill and an agent (`painter/fix-flap`,
// `painter/fixer` — the finders' own plugin-scoped ids), and a project root the test
// fills with its own skills. `down` speaks of the daemon side of the seam: while it is
// set, `loadedList` refuses the way a silent daemon does, and nothing else changes.
async function chat() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-loaded-list-')));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-loaded-list-sessions-'));
  made.push(root, sessions);
  fs.mkdirSync(path.join(root, '.git'));
  const available = path.join(root, 'plugins-available');
  const enabled = path.join(root, 'plugins-enabled');
  const plug = path.join(available, 'painter');
  write(path.join(plug, 'manifest.json'), JSON.stringify({ name: 'painter', version: '1.0.0', hostApi: HOST_API, skills: ['skills/fix-flap'], agents: ['agents/fixer.md'] }));
  write(path.join(plug, 'index.ts'), 'export default ({ make }) => make(\'painter\', {});\n');
  write(path.join(plug, 'skills', 'fix-flap', 'SKILL.md'), doc('when the flap must be fixed', 'Fix the flap.'));
  write(path.join(plug, 'agents', 'fixer.md'), '---\ndescription: fixes the flap on command\n---\nYou fix flaps.\n');
  fs.mkdirSync(enabled, { recursive: true });
  fs.symlinkSync(plug, path.join(enabled, 'painter'));
  const world = { down: false };
  const model = new ScriptedModel();
  const extra = { sessions: { dir: sessions }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } };
  const ui = await bootApp(model, 200, 50, undefined, extra, {
    dirs: { available, enabled }, toastMs: 10_000, startDir: root,
    brainClient: (local) => {
      const refused = { ok: 'refused' as const, error: 'loadedList: the daemon is not answering' };
      return new Proxy(local, {
        get: (target, prop) => {
          if (prop === 'loadedList') return (id: string) => (world.down ? Promise.resolve(refused) : target.loadedList(id));
          const v = (target as unknown as Record<string, unknown>)[String(prop)];
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      }) as unknown as typeof local;
    },
  });
  await ui.press('F');
  return { root, sessions, world, model, ui, skills: path.join(root, '.flow-assist', 'skills') };
}

test('the /skill list reads the daemon\'s answer, and flips to trusted after the record write', async () => {
  const { model, ui, world, skills } = await chat();
  const dir = path.join(skills, 'proj');
  write(path.join(dir, 'SKILL.md'), doc('Ships the project', 'PROJ-STEPS go'));
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]);
  await ask(ui, '/skill');
  await settleUntil(() => frameOf(ui).includes('/skill painter/fix-flap'));
  // The note names both, with the standing each row carries: the plugin's own and the
  // project's, the project one never loaded.
  expect(frameOf(ui)).toContain('/skill painter/fix-flap — when the flap must be fixed · plugin painter · trusted with its plugin');
  expect(frameOf(ui)).toContain('/skill proj — Ships the project · project · not loaded yet');
  // The run's consent flow: the person's yes records the content it was asked about.
  await ask(ui, '/skill proj');
  await settleUntil(() => frameOf(ui).includes('(y/n)'));
  const fresh = loadSkillFresh(dir, { kind: 'project' });
  expect(fresh.ok && skillTrusted(fresh.skill)).toBe(false);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 1);
  // The trust record lands before the flow sends: `proj` joins the skills the model may
  // load, and that change of the frozen list is one note ahead of the skill's own
  // message — both in the request the yes started.
  const body = (req: RecordedRequest) => JSON.stringify(req.messages);
  expect(body(model.requests[0]!)).toContain('The skills list changed — new: proj — Ships the project');
  expect(body(model.requests[0]!)).toContain('[The skill «proj»');
  expect(body(model.requests[0]!)).toContain('PROJ-STEPS go');
  await settleUntil(() => fresh.ok && skillTrusted(fresh.skill));
  // And the next list flips it to trusted — no restart, no menu re-open.
  await ask(ui, '/skill');
  await settleUntil(() => frameOf(ui).includes('/skill proj — Ships the project · project · trusted'));
  expect(frameOf(ui)).toContain('/skill proj — Ships the project · project · trusted');
  // The note is the daemon's answer, never the screen's own reading: while the daemon is
  // silent the last answer still serves a run, and a conversation with no answer of its
  // own says so instead of inventing a list.
  world.down = true;
  await ask(ui, '/skill proj');
  await settleUntil(() => model.requests.length === 2);
  expect(body(model.requests[1]!)).toContain('PROJ-STEPS go');
  await ask(ui, '/new');
  await settle(6);
  await ask(ui, '/skill');
  await settleUntil(() => frameOf(ui).includes('the daemon did not answer what is loaded'));
  expect(frameOf(ui)).toContain('the daemon did not answer what is loaded');
  ui.app.unmount();
});

test('a run right after boot resolves against a fresh answer, not an empty projection', async () => {
  const { model, ui } = await chat();
  model.script([{ text: 'ok' }]);
  // No /skill list and no completion before it: the run asks the daemon itself.
  await ask(ui, '/skill painter/fix-flap');
  await settleUntil(() => model.requests.length === 1);
  expect(firstUser(model.requests[0]!)).toContain('[The skill «painter/fix-flap»');
  expect(firstUser(model.requests[0]!)).toContain('Fix the flap.');
  expect(frameOf(ui)).not.toContain('no skills found');
  expect(frameOf(ui)).not.toContain('no skill named');
  expect(frameOf(ui)).not.toContain('(y/n)');
  ui.app.unmount();
});

test('a project skill whose bytes moved under the record asks again, under the changed title', async () => {
  const { ui, world, skills } = await chat();
  const dir = path.join(skills, 'proj');
  write(path.join(dir, 'SKILL.md'), doc('Ships the project', 'PROJ-STEPS go'));
  const fresh = loadSkillFresh(dir, { kind: 'project' });
  if (!fresh.ok) throw new Error('unreadable');
  recordSkillLoad(fresh.skill);
  // The projection is warmed with the row as the daemon lists it: `recorded`.
  await ask(ui, '/skill');
  await settleUntil(() => frameOf(ui).includes('/skill proj — Ships the project · project · trusted'));
  // The daemon goes silent, the cache serves that `recorded` row, and the BYTES move
  // under the record. The consent gate guards the bytes it sends: this ask must fire and
  // must say "changed since you last loaded it" — a gate that reads only the row's
  // standing sends the moved bytes to the model with no question at all (this pin fails
  // on a standing-only gate), and a gate that titles the ask from the row says "you have
  // not loaded" here.
  world.down = true;
  write(path.join(dir, 'SKILL.md'), doc('Ships the project', 'PROJ-STEPS v2'));
  await ask(ui, '/skill proj');
  await settleUntil(() => frameOf(ui).includes('(y/n)'));
  expect(frameOf(ui)).toContain('skill «proj» changed since you last loaded it');
  expect(frameOf(ui)).not.toContain('is a project skill you have not loaded');
  await ui.press('n');
  await settleUntil(() => frameOf(ui).includes('was not loaded'));
  ui.app.unmount();
});

test('two conversations with different roots see their own lists', async () => {
  const { ui, root } = await chat();
  // Each root is a git top of its own: the project's skills live at the git top's
  // `.flow-assist/skills`, the roots being nested here beside each other.
  const rootA = path.join(root, 'a');
  const rootB = path.join(root, 'b');
  fs.mkdirSync(path.join(rootA, '.git'), { recursive: true });
  fs.mkdirSync(path.join(rootB, '.git'), { recursive: true });
  write(path.join(rootA, '.flow-assist', 'skills', 'skill-a', 'SKILL.md'), doc('the A skill'));
  write(path.join(rootB, '.flow-assist', 'skills', 'skill-b', 'SKILL.md'), doc('the B skill'));
  await ask(ui, `/cd ${rootA}`);
  await settleUntil(() => frameOf(ui).includes(`in ${rootA}`));
  await ask(ui, '/skill');
  await settleUntil(() => frameOf(ui).includes('the A skill'));
  expect(frameOf(ui)).toContain('/skill skill-a — the A skill · project · not loaded yet');
  expect(frameOf(ui)).not.toContain('skill-b');
  await ask(ui, '/new');
  await settle(6);
  await ask(ui, `/cd ${rootB}`);
  await settleUntil(() => frameOf(ui).includes(`in ${rootB}`));
  await ask(ui, '/skill');
  await settleUntil(() => frameOf(ui).includes('the B skill'));
  expect(frameOf(ui)).toContain('/skill skill-b — the B skill · project · not loaded yet');
  expect(frameOf(ui)).not.toContain('skill-a');
  ui.app.unmount();
});
