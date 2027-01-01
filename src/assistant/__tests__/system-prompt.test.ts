import { expect, test } from 'bun:test';
import { EDIT_TOOL_RULE, STOPPED_TURN, baseStatic, failedTurn, joinSystem, memoryBlock, planBlock, roundCapTurn, summaryBlock, systemParts } from '../system-prompt.ts';
import { subagentPrompt, workerPrompt } from '../conversation-turn.ts';

const fact = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, description: `about ${id}`, type: 'note', text: `the ${id}`, mtimeMs: 0, ...over }) as never;

test('the base holds the English anchor and the person, and asks for the Next: shape', () => {
  const s = baseStatic({ ai: { assistantLanguage: 'ru' }, user: { name: 'Ann', login: 'ann1' } });
  expect(s).toContain('Always respond in English unless the user explicitly asks for another language.');
  expect(s).toContain('You are talking to Ann (login ann1)');
  expect(s).toContain('starts with "Next:"');
  expect(baseStatic({})).not.toContain('You are talking to');
});

test('the base holds the English anchor and the write directive follows the reply language', () => {
  const s = baseStatic({ ai: { language: 'ru' } });
  expect(s).toContain('Always respond in English unless the user explicitly asks for another language.');
  expect(s).toContain('Never switch to another language because the context, files or tool output are written in it.');
  expect(s).toContain('write in the language you are responding in.');
  expect(s).not.toContain('Always respond in ru');
});

test('the done-list rule requires receipts', () => {
  const s = baseStatic({});
  expect(s).toContain('done, implemented or verified');
  expect(s).toContain('names only items with a receipt');
  expect(s).toContain('the result you have seen');
});

test('the claims lane is named in the prompt', () => {
  expect(baseStatic({})).toContain('claimed, not verified');
});

test('the claims clamps name the scenario and the verdict', () => {
  const s = baseStatic({});
  expect(s).toContain('A claim about what the UI does names the ui-frames scenario that shows it, and stands on an --expect run of that scenario.');
  expect(s).toContain('Call the whole task done, ready or fixed only behind a named reviewer\'s verdict; with none, say what was done and what remains — "claimed, not verified".');
});

test('the standing prompt says a change goes through a write tool, never a shell command that rewrites the file', () => {
  const s = baseStatic({});
  expect(s).toContain(EDIT_TOOL_RULE);
  expect(s).toContain('never through a shell command that rewrites the file');
  expect(s).toContain('write_file, edit_file, workspace_write');
  expect(s).toContain('shown to the person as a diff in the chat');
  // The worker's and a subagent's standing prompt carry it too — not the chat's alone.
  expect(workerPrompt()).toContain(EDIT_TOOL_RULE);
  expect(subagentPrompt()).toContain(EDIT_TOOL_RULE);
  // The language anchor stays after the rule, so the anchor is still the first line.
  expect(s.indexOf('Always respond in English')).toBeLessThan(s.indexOf(EDIT_TOOL_RULE));
});

test('empty parts are left out and the order is base, screens, memory, project, plan, children, summary', () => {
  const p = systemParts({}, '## Screens\n- demo — key F2', '## Your memory\nm', [{ id: 't1', text: 'do it', status: 'pending' }], 'older turns', [], '## Your live children (label · kind · state · node)\nkid · task · working · c7');
  const joined = joinSystem(p, '## Project instructions\nx')!;
  const at = (s: string) => joined.indexOf(s);
  expect(at('Always respond')).toBeLessThan(at('## Screens'));
  expect(at('## Screens')).toBeLessThan(at('## Your memory'));
  expect(at('## Your memory')).toBeLessThan(at('## Project instructions'));
  expect(at('## Project instructions')).toBeLessThan(at('## Current task plan'));
  expect(at('## Current task plan')).toBeLessThan(at('## Your live children'));
  expect(at('## Your live children')).toBeLessThan(at('Summary of the conversation'));
  const bare = systemParts({}, '', '', [], '');
  expect([bare.screens, bare.memory]).toEqual(['', '']);
  expect(joinSystem(bare, '')).toBe(baseStatic({}));
  expect(joinSystem({ base: '', screens: '', memory: '', plan: '', children: '', summary: '' }, '')).toBeNull();
  expect(planBlock([])).toBe('');
  expect(summaryBlock('')).toBe('');
  expect(memoryBlock([], [])).toBe('');
});

test('the plan block names each unassigned promise, nothing when the inventory is empty', () => {
  const plan = [{ id: 't1', text: 'read the diff', status: 'pending' as const }];
  const open = [{ source: 'the unread counter', text: 'show the count' }];
  const closed = { source: 'the quiet line', text: 'keep it quiet', decision: 'dropped: superseded' };
  const block = planBlock(plan, open);
  expect(block).toContain('Unassigned promises — each needs a task or a decision:');
  expect(block).toContain('◇ the unread counter — show the count');
  // A closed record is the audit trail, not a row.
  expect(planBlock(plan, [closed])).not.toContain('Unassigned promises');
  // An empty inventory leaves the block as it was.
  expect(planBlock(plan, [])).not.toContain('Unassigned promises');
  // The inventory is visible even when the plan holds no items at all.
  expect(planBlock([], open)).toContain('◇ the unread counter — show the count');
});

test('the memory block lists the index and leaves out a fact changed outside flow-assist', () => {
  const block = memoryBlock([fact('kept')], [fact('edited', { outside: true })]);
  expect(block).toContain('## Your memory');
  expect(block).toContain('kept');
  expect(block).not.toContain('edited');
  expect(memoryBlock([fact('a', { outside: true })], [])).toBe('');
});

test('the closing lines of an unfinished turn', () => {
  expect(STOPPED_TURN).toContain('Stopped by the person');
  expect(roundCapTurn(12, 'read_file')).toContain('after 12 rounds, its limit for one turn (ai.maxRounds); my last step was read_file');
  // A background task's cap names its own key.
  expect(roundCapTurn(12, 'read_file', undefined, 'taskRounds')).toContain('after 12 rounds, its limit for one turn (ai.taskRounds); my last step was read_file');
  expect(roundCapTurn(12, undefined, 5000)).toContain('5000 tokens, its budget for one turn (ai.maxTurnTokens)');
  expect(failedTurn('  LLM 500\n boom ')).toBe('(This turn failed before I could finish: LLM 500 boom.)');
  expect(failedTurn('')).toBe('(This turn failed before I could finish.)');
});
