// What a compaction asks for and what it accepts back (src/assistant/compaction.ts).
import { expect, test } from 'bun:test';
import {
  HANDOFF_SECTIONS, SHORT_CHARS, autoCompactLimits, compactionInstruction, overThreshold, retryNote, summaryProblem,
} from '../compaction.ts';
import { hasToolMarkup, markupToolNames, stripToolMarkup } from '../tool-markup.ts';

const handoff = (extra = '') => [
  '## Goal', 'Port the engine to the new toolchain.',
  '## Done (verified)', '- commit a1b2c3d "engine: moves" — src/engine.pm; `pmt build` passed.',
  '## Claims', '- `pmt test castling` should work on the new toolchain.',
  '## Promises', 'none',
  '## In progress', 'Castling. Next step: run `pmt test castling`.',
  '## Open decisions', 'none',
  '## Facts learned', '- `pmt` needs `--std 2`.',
  extra,
].join('\n');

// A handoff whose Done and Claims lanes say these lines.
const lanes = (done: string[], claims: string[] = []) => [
  '## Goal', 'Port the engine to the new toolchain.',
  '## Done (verified)', ...done.map((l) => `- ${l}`),
  '## Claims', ...claims.map((l) => `- ${l}`),
  '## Promises', 'none',
  '## In progress', 'Castling. Next step: run `pmt test castling`.',
  '## Open decisions', 'none',
  '## Facts learned', '- `pmt` needs `--std 2`.',
].join('\n');

test('a done line without a result is refused', () => {
  const p = summaryProblem(lanes(['Implemented the widget']), 100);
  expect(p).toMatch(/Done line/);
  expect(p).toContain('Implemented the widget');
  expect(summaryProblem(lanes(['Ran the tests']), 100)).toContain('Ran the tests');
});

test('a done line with its result passes', () => {
  expect(summaryProblem(lanes(['Ran bun test — 137 pass']), 100)).toBeNull();
  // A negative result is a result: a declined call and an error are receipts too.
  expect(summaryProblem(lanes(['`pmt deploy` — Declined', 'the write to src/api.ts returned Error']), 100)).toBeNull();
});

test('a bare statement about the tests carries no result — name the call or the count', () => {
  // "The tests pass" states an outcome about nothing that was seen: no call, no count.
  expect(summaryProblem(lanes(['The tests pass']), 100)).toContain('The tests pass');
  // Its negative twin is just as unverifiable.
  expect(summaryProblem(lanes(['The tests fail']), 100)).toContain('The tests fail');
  // The named call with its outcome, or the count, is the result.
  expect(summaryProblem(lanes(['`bun test` passed']), 100)).toBeNull();
  expect(summaryProblem(lanes(['all 27 tests pass']), 100)).toBeNull();
});

test('the claim riding a heading tail is checked like any Done line', () => {
  // The tail is the lane's first claim: `## Done (verified): …` is not a way to state
  // something unverified without answering for it.
  const tails = (doneHead: string) => [
    '## Goal', 'Port the engine to the new toolchain.',
    doneHead,
    '## Claims', '- `pmt test castling` should work on the new toolchain.',
    '## Promises', 'none',
    '## In progress', 'Castling. Next step: run `pmt test castling`.',
    '## Open decisions', 'none',
    '## Facts learned', '- `pmt` needs `--std 2`.',
  ].join('\n');
  const p = summaryProblem(tails('## Done (verified): implemented the widget'), 100);
  expect(p).toMatch(/Done line/);
  expect(p).toContain('implemented the widget');
  expect(summaryProblem(tails('## Done (verified): implemented the widget — bun test, 137 pass'), 100)).toBeNull();
});

test('a count tail is refused as a count, not as a claim', () => {
  // A count of the lines below makes no claim of its own — the retry names it a count,
  // and the lines below carry their own results.
  const summary = [
    '## Goal', 'Port the engine to the new toolchain.',
    '## Done (verified): 5 items',
    '- Ran bun test — 137 pass',
    '- `pmt deploy` — Declined',
    '## Claims', '- `pmt test castling` should work on the new toolchain.',
    '## Promises', 'none',
    '## In progress', 'Castling. Next step: run `pmt test castling`.',
    '## Open decisions', 'none',
    '## Facts learned', '- `pmt` needs `--std 2`.',
  ].join('\n');
  const p = summaryProblem(summary, 100);
  expect(p).toContain('is a count, not a claim');
});

test('a Done line that begins with a section word claims instead of hiding', () => {
  // `- Done, implemented the widget` is a claim of the Done lane, checked like any —
  // never a heading nothing sits under.
  const p = summaryProblem(lanes(['Done, implemented the widget']), 100);
  expect(p).toMatch(/Done line/);
  expect(p).toContain('implemented the widget');
});

test('a section word inside the Done lane switches no lane and exempts nothing', () => {
  // `- Claims: …` and `- Facts learned: …` mid-lane are prose, never a lane switch:
  // every later Done line still answers for its result — and so do they, pinned below.
  expect(summaryProblem(lanes(['Claims: implemented the widget', 'Ran the tests']), 100)).toContain('Ran the tests');
  expect(summaryProblem(lanes(['Facts learned: the parser is picky', 'Ran the tests']), 100)).toContain('Ran the tests');
  // A claim of the Claims lane needs no receipt — in its own lane; the marker moved
  // there is a marker still, and the receipted Done line beside it passes.
  expect(summaryProblem(lanes(['Ran bun test — 137 pass'], ['Claims: nothing new']), 100)).toBeNull();
});

test('a label shaped bullet in the Done lane is a claim like any line there', () => {
  // `- Claims: …` is not the heading and hides nothing: in the Done lane it is a claim,
  // alone or not, and answers for the result behind it — the retry's "move the line to
  // `Claims`" is exactly what the line owes.
  const p = summaryProblem(lanes(['Claims: implemented the widget']), 100);
  expect(p).toMatch(/Done line/);
  expect(p).toContain('implemented the widget');
  const f = summaryProblem(lanes(['Facts learned: the cache dropped']), 100);
  expect(f).toMatch(/Done line/);
  expect(f).toContain('the cache dropped');
  const bare = summaryProblem(lanes(['Claims.']), 100);
  expect(bare).toMatch(/Done line/);
  expect(bare).toContain('Claims.');
});

test('a heading tail of another lane carries no receipt here', () => {
  // `**Claims:** …` is a heading with its claim in the tail, and the tail answers in
  // the lane the heading names — a Claims claim needs no receipt. This holds the line
  // apart from a list item of the same words, which is a Done claim (pinned above).
  const text = [
    '## Goal', 'Port the engine to the new toolchain.',
    '## Done (verified)', '**Claims:** The w key probably switches views.', '- Ran bun test — 137 pass',
    '## Claims', 'none',
    '## Promises', 'none',
    '## In progress', 'Castling. Next step: run `pmt test castling`.',
    '## Open decisions', 'none',
    '## Facts learned', '- `pmt` needs `--std 2`.',
  ].join('\n');
  expect(summaryProblem(text, 100)).toBeNull();
});

test('a punctuation-only section word is prose of its lane and switches no lane', () => {
  // `Claims.`, `Claims,` and `Facts learned.` end in sentence punctuation — not the
  // heading's own marks — so they are prose of the lane they sit in, never the
  // heading on its own: the gate stays on and the line after them answers for its
  // result. The same probe with `Claims:` and a prose tail behaves identically.
  for (const word of ['Claims.', 'Claims,', 'Facts learned.', 'Claims: implemented the widget']) {
    const p = summaryProblem(lanes([word, 'Ran the tests']), 100);
    expect(p).toMatch(/Done line/);
    expect(p).toContain('Ran the tests');
  }
});

test('the done gate holds the class: one matrix of fragments and verdicts', () => {
  // The invariant, row by row: the lane starts closed; a heading on its own — the
  // spelling's remainder, its marks and any bullet aside, is nothing but its own
  // marks — moves lanes wherever it lands; a Done-shaped line with a tail, bulleted
  // or not, opens the Done lane wherever it lands and its tail is always a checked
  // Done claim; every other line of the open Done lane is a checked claim; lines
  // outside the Done lane are untouched.
  const frame = (mid: string) => [
    '## Goal', 'Port the engine to the new toolchain.',
    mid,
    '## Promises', 'none',
    '## In progress', 'Castling. Next step: run `pmt test castling`.',
    '## Open decisions', 'none',
    '## Facts learned', '- `pmt` needs `--std 2`.',
  ].join('\n');
  const refused = (claim: string) => `Done line "${claim}" carries no result behind it`;
  const rows: Array<[string, string, string | null]> = [
    ['a receipted Done claim under the real heading passes',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n## Claims\n- The w key probably switches views.'), null],
    ['a bare Done claim under the real heading is refused',
      frame('## Done (verified)\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['the tail on the Done heading itself is checked',
      frame('## Done (verified): implemented the widget\n## Claims\nnone'), refused('implemented the widget')],
    ['the tail on the Done heading with its receipt passes',
      frame('## Done (verified): implemented the widget — bun test, 137 pass\n## Claims\nnone'), null],
    ['a bold done tail is checked wherever it lands',
      frame('Claims: The w key probably switches views.\n**done**: y'), refused('y')],
    ['a bulleted Done declaration checks its own tail',
      frame('- Done (verified): implemented the widget\n## Claims\nnone'), refused('implemented the widget')],
    ['a bulleted Done declaration holds the bare claim after it',
      frame('- Done (verified): fixed the gate — bun test, 137 pass\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['a Done-shaped line inside the open lane is a claim of that lane',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n- Done, implemented the widget\n## Claims\nnone'), refused('implemented the widget')],
    ['a Done-shaped line inside the open lane keeps the gate on',
      frame('## Done (verified)\n- Done (verified): fixed the gate — bun test, 137 pass\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['a Claims label bullet in the Done lane is a claim',
      frame('## Done (verified)\n- Claims: implemented the widget\n## Claims\nnone'), refused('implemented the widget')],
    ['a Facts learned label bullet in the Done lane is a claim',
      frame('## Done (verified)\n- Facts learned: the cache dropped\n## Claims\nnone'), refused('the cache dropped')],
    ['a punctuation-only Claims bullet in the Done lane is a claim',
      frame('## Done (verified)\n- Claims.\n## Claims\nnone'), refused('Claims.')],
    ['a Claims label bullet lets no later line out',
      frame('## Done (verified)\n- Claims: implemented the widget\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['a punctuation-only section word lets no later line out',
      frame('## Done (verified)\n- Claims.\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['a Claims, tail lets no later line out',
      frame('## Done (verified)\n- Claims,\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['a Facts learned. tail lets no later line out',
      frame('## Done (verified)\n- Facts learned.\n- Ran the tests\n## Claims\nnone'), refused('Ran the tests')],
    ['bare Claims: with an empty tail moves lanes',
      frame('## Done (verified)\n- Ran bun test — 137 pass\nClaims:\nThe w key probably switches views.'), null],
    ['a Claims: bullet with an empty tail moves lanes',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n- Claims:\nThe w key probably switches views.'), null],
    ['a bold Claims tail mid-lane is its own lane\'s claim and is exempt',
      frame('## Done (verified)\n**Claims:** The w key probably switches views.\n- Ran bun test — 137 pass\n## Claims\nnone'), null],
    ['a receipted commit line beside a declined call passes',
      frame('## Done (verified)\n- commit a1b2c3d "engine: moves" — src/engine.pm; `pmt deploy` — Declined\n## Claims\nnone'), null],
    ['the Claims-lane marker beside a receipted Done line stays untouched',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n## Claims\n- Claims: nothing new'), null],
    ['the same label bullet beside a receipted Done line is refused by name',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n- Claims: nothing new\n## Claims\nnone'), refused('nothing new')],
    ['a fully Claims fragment is untouched',
      frame('## Done (verified)\nnone\n## Claims\n- Should work.\n- Claims: nothing new'), null],
    ['a Done lane whose one claim is "none" is the lane\'s honest emptiness',
      frame('**Done:** none\n## Claims\n- The w key probably switches views.'), null],
    ['a "none" beside other claims owes a result like them',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n- none\n## Claims\nnone'), refused('none')],
    ['a Claims label bullet saying "none" beside claims is not exempt',
      frame('## Done (verified)\n- Ran bun test — 137 pass\n- Claims: none\n## Claims\nnone'), refused('none')],
    ['a Done tail "none" beside claims is checked too',
      frame('Done: none\n- Ran the tests\n## Claims\nnone'), refused('none')],
  ];
  const wrong: string[] = [];
  for (const [name, fragment, expected] of rows) {
    const p = summaryProblem(fragment, 100);
    const ok = expected === null
      ? p === null
      : typeof p === 'string' && p.includes(expected);
    if (!ok) wrong.push(`${name}: expected ${expected ?? 'null'}, got ${JSON.stringify(p)}`);
  }
  expect(wrong).toEqual([]);
});

test('a commit receipt is hex letters beside digits — not a word, not a number run', () => {
  // "decade", "123456" and "20261203" name no commit; a real abbreviation does.
  expect(summaryProblem(lanes(['Shipped the decade fix']), 100)).toContain('Shipped the decade fix');
  expect(summaryProblem(lanes(['commit 123456 — src/engine.pm']), 100)).toContain('commit 123456');
  expect(summaryProblem(lanes(['commit 20261203 — src/engine.pm']), 100)).toContain('20261203');
  expect(summaryProblem(lanes(['Shipped the parser fix in 4f2a9c1']), 100)).toBeNull();
});

test('a done line naming a commit by its hash carries its receipt', () => {
  // The instruction names this shape itself: the commit (hash and subject) and the
  // file path, or the commit named inline.
  expect(summaryProblem(lanes(['commit a1b2c3d "engine: moves" — src/engine.pm']), 100)).toBeNull();
  expect(summaryProblem(lanes(['Shipped the parser fix in 4f2a9c1']), 100)).toBeNull();
  // Six is the shortest unambiguous abbreviation and names a commit too; five figures
  // name nothing.
  expect(summaryProblem(lanes(['Shipped the fix in 2d4e39']), 100)).toBeNull();
  expect(summaryProblem(lanes(['Shipped the fix in 4f2a9']), 100)).toContain('4f2a9');
  // The shape is a hash beside a commit or work word — not a bare statement, which
  // stays refused.
  expect(summaryProblem(lanes(['Ran the tests']), 100)).toContain('Ran the tests');
  expect(summaryProblem(lanes(['Implemented the widget']), 100)).toContain('Implemented the widget');
});

test('a claims line needs no receipt', () => {
  const p = summaryProblem(lanes(['none'], ['The w key probably switches views.']), 100);
  expect(p).toBeNull();
  // And an empty Done lane — nothing was verified here — says so silently.
  expect(summaryProblem(lanes([], ['The w key probably switches views.']), 100)).toBeNull();
});

test('the sections carry both lanes', () => {
  const text = compactionInstruction();
  expect(text).toContain('## Done (verified)');
  expect(text).toContain('## Claims');
  expect(text).toMatch(/legal and honorable/);
  expect(text).toMatch(/never a punishment/);
});

test('a summary with no Promises section is refused', () => {
  // The lane is required like the rest: a handoff that folds a design promise away
  // leaves the next model no place to read it.
  const without = handoff().replace('## Promises\nnone\n', '');
  expect(without).not.toContain('## Promises');
  const p = summaryProblem(without, 100);
  expect(p).toMatch(/missing the sections/);
  expect(p).toContain('Promises');
});

test('a carried promise keeps its design line', () => {
  // The summarizer is told to keep the design line a promise came from, and the gate
  // accepts the lane beside the claims: a promise is not a Done claim and owes no
  // result behind it.
  expect(compactionInstruction()).toContain('## Promises — what the design promised that no task carries: an unassigned promise per line, each with its design line, "none" when every promise has a task or a recorded decision.');
  const text = [
    '## Goal', 'Port the engine to the new toolchain.',
    '## Done (verified)', '- Ran bun test — 137 pass',
    '## Claims', 'none',
    '## Promises', '- the unread counter — show the count',
    '## In progress', 'Castling. Next step: run `pmt test castling`.',
    '## Open decisions', 'none',
    '## Facts learned', '- `pmt` needs `--std 2`.',
  ].join('\n');
  expect(summaryProblem(text, 100)).toBeNull();
});

test('the instruction names every section, and asks for no question and no pleasantries', () => {
  const text = compactionInstruction();
  for (const s of HANDOFF_SECTIONS) expect(text).toContain(`## ${s}`);
  expect(text).toMatch(/handoff/i);
  expect(text).toMatch(/no question/i);
  expect(text).toMatch(/carry forward/i);
});

test('a handoff with every section and a sensible size passes', () => {
  expect(summaryProblem(handoff(), 2_000)).toBeNull();
});

test('headings are found loosely: bold, a colon, another case', () => {
  // A heading that carries its statement in its tail answers for it: the `done` tail
  // here names its result, and the tails of the other lanes need none.
  const loose = '**Goal:** x\n**done**: y — bun test, 137 pass\nClaims: The w key probably switches views.\nPromises: none\nIN PROGRESS — z\nOpen questions: none\nFacts learned:\n- w';
  expect(summaryProblem(loose, 100)).toBeNull();
});

test('a summary without the sections is refused, naming the missing ones', () => {
  const p = summaryProblem('Отлично! Какой следующий шаг предпочитаете?', 100);
  expect(p).toMatch(/missing the sections/);
  expect(p).toContain('Goal');
  expect(p).toContain('Facts learned');
  const partial = summaryProblem('## Goal\nx\n## Done\ny', 100);
  expect(partial).not.toContain('Goal,');
  expect(partial).toContain('In progress');
});

test('short is under 1% of the compacted tokens AND under the character floor', () => {
  // ~60 tokens of summary for 125k compacted: 0.05% — and far under the floor.
  const small = handoff();
  expect(small.length).toBeLessThan(SHORT_CHARS);
  expect(summaryProblem(small, 125_000)).toMatch(/too short/);
  // The same text for 5k compacted is over 1%: fine.
  expect(summaryProblem(small, 5_000)).toBeNull();
  // Over the floor is never short, however much was compacted.
  const long = handoff('x'.repeat(SHORT_CHARS));
  expect(summaryProblem(long, 10_000_000)).toBeNull();
});

test('the retry note says what was wrong', () => {
  expect(retryNote('it is too short')).toContain('it is too short');
  expect(retryNote('x')).toMatch(/again/);
  // It names as many sections as the handoff has — never a hard-coded count.
  expect(retryNote('x')).toContain(`all ${HANDOFF_SECTIONS.length} sections`);
  // A Done line with no result moves to `Claims` — never dressed up.
  expect(retryNote('its Done line "Ran the tests" carries no result behind it')).toContain('move the line to `Claims`');
  expect(retryNote('x')).toMatch(/rather than dressing it up/);
});

test('tool-call markup is detected and stripped, closed or cut off', () => {
  const dsml = 'Checking.\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="read_file">\n<｜DSML｜parameter name="path" string="true">a.ts</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>\nThen more.';
  expect(hasToolMarkup(dsml)).toBe(true);
  expect(stripToolMarkup(dsml)).toBe('Checking.\n\nThen more.');
  const tagged = 'a <tool_call>{"name":"x","arguments":{}}</tool_call> b';
  expect(stripToolMarkup(tagged)).toBe('a  b');
  const fc = 'x\n<function_calls>\n<invoke name="ls">\n<parameter name="p">.</parameter>\n</invoke>\n</function_calls>';
  expect(stripToolMarkup(fc)).toBe('x');
  const bare = 'y\n<invoke name="ls"><parameter name="p">.</parameter></invoke>\nz';
  expect(stripToolMarkup(bare)).toBe('y\n\nz');
  // Cut off mid-call: everything from the opening tag goes.
  expect(stripToolMarkup('keep\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="x">')).toBe('keep');
  // Stray tokens of the DSML family go too.
  expect(stripToolMarkup('p <｜tool▁calls▁begin｜> q')).toBe('p  q');
  expect(hasToolMarkup('plain text with <b>html</b> and a < b')).toBe(false);
  expect(stripToolMarkup('plain text with <b>html</b>')).toBe('plain text with <b>html</b>');
});

test('ai.autoCompact: on at 0.8 by default, the threshold held to 0.5–0.95', () => {
  expect(autoCompactLimits(undefined)).toEqual({ enabled: true, threshold: 0.8 });
  expect(autoCompactLimits({ autoCompact: { enabled: false } })).toEqual({ enabled: false, threshold: 0.8 });
  expect(autoCompactLimits({ autoCompact: { threshold: 0.2 } }).threshold).toBe(0.5);
  expect(autoCompactLimits({ autoCompact: { threshold: 1 } }).threshold).toBe(0.95);
  expect(autoCompactLimits({ autoCompact: { threshold: 'x' } }).threshold).toBe(0.8);
});

test('overThreshold compares the next request to the share of the window', () => {
  const on = { enabled: true, threshold: 0.8 };
  expect(overThreshold(81_000, 100_000, on)).toBe(true);
  expect(overThreshold(80_000, 100_000, on)).toBe(false);
  expect(overThreshold(99_000, 100_000, { ...on, enabled: false })).toBe(false);
});

test('the tools a markup block names are read from either family', () => {
  expect(markupToolNames('<｜DSML｜function_calls>\n<｜DSML｜invoke name="search_in_files">\n</｜DSML｜invoke>')).toEqual(['search_in_files']);
  expect(markupToolNames('<tool_call>{"name": "read_file", "arguments": {}}</tool_call>')).toEqual(['read_file']);
  expect(markupToolNames('<invoke name="a"></invoke><invoke name="b"></invoke>')).toEqual(['a', 'b']);
  expect(markupToolNames('no markup')).toEqual([]);
});

test('a nameless call is markup where its shape is one tool\'s arguments', () => {
  // The incident's shape, synthetic content: `ask_user`'s arguments alone — nothing
  // naming the tool — wrapped in parens as the model's broken syntax writes them.
  const incident = '({questions:[{"header":"Build","question":"Ship it now?","options":[{"label":"Ship","description":"One commit."},{"label":"Wait","description":"Hold for review."}]}]})';
  expect(hasToolMarkup(incident)).toBe(true);
  expect(markupToolNames(incident)).toEqual(['ask_user']);
  expect(stripToolMarkup(incident)).toBe('');
  // The wrapping variants: double parens, the plain parenthesized body without its
  // braces, and the object alone.
  const variants = [
    '(({questions:[{question:"Q?",options:[{label:"A"},{label:"B"}]}]}))',
    '(questions:[{question:"Q?",options:[{label:"A"},{label:"B"}]}])',
    '{questions:[{question:"Q?",options:[{label:"A"},{label:"B"}]}]}',
  ];
  for (const v of variants) {
    expect(hasToolMarkup(v)).toBe(true);
    expect(markupToolNames(v)).toEqual(['ask_user']);
    expect(stripToolMarkup(v)).toBe('');
  }
  // The blob beside text keeps the text; the blob goes wherever it stands.
  const beside = `Before I go on, the question:\n${incident}\nThank you.`;
  expect(hasToolMarkup(beside)).toBe(true);
  expect(stripToolMarkup(beside)).toBe('Before I go on, the question:\n\nThank you.');
  // The claimed name is the one tool whose arguments the shape is: it is a tool the
  // model has, so the corrective round names nothing as missing.
  expect(markupToolNames(`x ${variants[0]} y`)).toEqual(['ask_user']);
});

test('the bare-key reader quotes keys only outside strings: a value\'s own colons hold', () => {
  // A rewrite across the whole text would quote inside these values and drop the very
  // blob the recovery exists for: the class is keys outside strings, nothing else.
  const prose = '({questions:[{question:"Leaving now — Hi, there: x — decide?",options:[{label:"A"},{label:"B"}]}]})';
  expect(hasToolMarkup(prose)).toBe(true);
  expect(markupToolNames(prose)).toEqual(['ask_user']);
  expect(stripToolMarkup(prose)).toBe('');
  const ident = '({questions:[{question:"Q?",header:"root { ident: x }",options:[{label:"A"},{label:"B"}]}]})';
  expect(hasToolMarkup(ident)).toBe(true);
  expect(markupToolNames(ident)).toEqual(['ask_user']);
  expect(stripToolMarkup(ident)).toBe('');
});

test('a blob that never reads whole is never claimed: single quotes, a trailing comma, a cut-off call', () => {
  for (const near of [
    "({questions:[{question:'Q?',options:[{label:'A'}]}]})",
    '({questions:[{question:"Q?",options:[{label:"A"},{label:"B"}]},]})',
    '({questions:[{question:"Q?',
  ]) {
    expect(hasToolMarkup(near)).toBe(false);
    expect(markupToolNames(near)).toEqual([]);
    expect(stripToolMarkup(near)).toBe(near);
  }
});

test('a nameless blob of an unclaimed shape is never markup: nothing is claimed, the text stays', () => {
  // A bare `{command: …}` is NOT unique to `run_command` — any shell tool takes a
  // command — so no name is read from it.
  const unclaimed = '({command:"ls"})';
  expect(hasToolMarkup(unclaimed)).toBe(false);
  expect(markupToolNames(unclaimed)).toEqual([]);
  expect(stripToolMarkup(unclaimed)).toBe(unclaimed);
  // Near-misses of the claimed shape: another key beside `questions`, an item that is
  // not a question, options that are not choices.
  for (const near of [
    '{questions:[{question:"Q?",options:[{label:"A"}]}],scope:"x"}',
    '{questions:[{what:"Q?",options:[{label:"A"}]}]}',
    '{questions:[{question:"Q?",options:["A"]}]}',
    '{questions:"Q?"}',
  ]) {
    expect(hasToolMarkup(near)).toBe(false);
    expect(markupToolNames(near)).toEqual([]);
    expect(stripToolMarkup(near)).toBe(near);
  }
});

test('a nameless blob shown as code is not markup: the example stays whole', () => {
  const fenced = 'Example of the call I meant:\n```\n({"questions":[{"question":"Q?","options":[{"label":"A"}]}]})\n```\nand clear.';
  expect(hasToolMarkup(fenced)).toBe(false);
  expect(stripToolMarkup(fenced)).toBe(fenced);
  const inline = 'The blob is `({questions:[{question:"Q?",options:[{label:"A"}]}]})` as typed.';
  expect(hasToolMarkup(inline)).toBe(false);
  expect(stripToolMarkup(inline)).toBe(inline);
});

test('tags shown as code are not markup: an answer or a handoff about them stays whole', () => {
  const inline = 'The stripper handles `<tool_call>` and `<invoke name="x">` blocks, closed or not.';
  expect(hasToolMarkup(inline)).toBe(false);
  expect(stripToolMarkup(inline)).toBe(inline);
  const fenced = 'Example:\n```\n<function_calls>\n<invoke name="ls">\n```\nAnd after it, more.';
  expect(hasToolMarkup(fenced)).toBe(false);
  expect(stripToolMarkup(fenced)).toBe(fenced);
  expect(markupToolNames(fenced)).toEqual([]);
  // Real markup beside code still goes; the code stays.
  expect(stripToolMarkup('see `<tool_call>`\n<tool_call>{"name":"x"}</tool_call>')).toBe('see `<tool_call>`');
});

test('the instruction asks for a length in proportion to what is compacted', () => {
  expect(compactionInstruction(200_000)).toMatch(/at least about [\d,]+ words/);
  const words = (t: number) => Number(/at least about ([\d,]+) words/.exec(compactionInstruction(t))![1]!.replace(/,/g, ''));
  expect(words(200_000)).toBeGreaterThan(words(20_000));
  expect(words(1_000)).toBeGreaterThanOrEqual(150); // a floor for a small conversation
});
