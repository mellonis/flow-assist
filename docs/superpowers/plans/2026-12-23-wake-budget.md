# A left session follows up on its own — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A session the chat has left (`headless`) starts follow-up turns from its inbox on its own — a task's result, a subagent's answer, a child's question, a peer message, the end of the model's own background shell — within one budget of `ai.leftMaxWakes` (25) turns between two messages from the person; a session on screen has no cap.

**Architecture:** `takeInbox`'s turn gate drops its `headless` clause and asks one predicate (`mayStartInboxTurn`) over a counter that lives on the home session; `mayWake` loses its cap, `headless` and "shown" clauses; `routeParentAsk` drops its `headless` refusal; `ai.leftMaxWakes` joins the `ai` config.

**Tech Stack:** TypeScript 7, Bun (`bun test`), the conversation rig (`src/__tests__/helpers/conversation.ts`) with `ScriptedModel`.

**Spec:** `docs/superpowers/specs/2026-12-23-wake-budget-design.md`

## Global Constraints

- Code comments and docs in English, present tense, no history (no "no longer", "used to", "now").
- No new dependency. One new file: `src/__tests__/left-followup.rig.test.ts`.
- `MAX_WAKES` and `wakeRun` are removed; the one constant is `LEFT_MAX_WAKES = 25`, the one key `ai.leftMaxWakes`.
- Reading `ai.leftMaxWakes` is lenient: unset or a value that is not a positive integer → `LEFT_MAX_WAKES`, never a throw.
- Run a test file with `bun test <file>`. Each task runs only its focused test file(s); the whole suite (`bun test`) is the ONE gate run at the end of all tasks, by the controller (Task 4 drops its whole-suite step for that reason).
- Every test asserts behaviour on the real objects (no new seam, no test-only hooks); tests never touch the person's files.

## Review Focus

1. `ai.leftMaxWakes` set to `0`, `-1`, `1.5` or `"many"` in a hand-edited `config.json` → the budget is `LEFT_MAX_WAKES` (25), the app starts, nothing throws.
2. Two inbox items landing in one batch in a left session → ONE turn and ONE budget spend (the spend is per turn, not per item).
3. A child's `ask_parent` arriving at a left session whose budget is spent → the question lands as a row and the child gets `NO_ANSWER` (no hang, no open ask, no waiting badge).
4. A pending y/n or question in the left session (or a draft held by the chat) → the inbox stays held, no turn starts, no budget is spent.
5. A pipeline trigger in a left session whose budget is spent → still starts its turn, and spends no budget.
6. A subagent the person started under a left session spends the HOME session's budget (one budget for the tree).

---

### Task 1: `ai.leftMaxWakes` config key

**Files:**
- Modify: `src/config/schema.ts:183-189` (after `peerFollowUp`)
- Modify: `src/loader/tools-core.ts:135-136` (`KEY_DEFAULTS`, after `'ai.peerFollowUp'`)
- Test: `src/config/__tests__/config.test.ts` (after the `ai.peerFollowUp` test at :72)

**Interfaces:**
- Produces: config key `ai.leftMaxWakes: number | undefined` in `hostConfigSchema.ai`.

- [ ] **Step 1: Write the failing test** in `src/config/__tests__/config.test.ts`:

```ts
test('config set ai.leftMaxWakes takes a positive integer — the model may not set it', () => {
  expect(validateConfigWriteValue(hostConfigSchema, 'ai.leftMaxWakes', 25)).toEqual({ ok: true, value: 25 });
  expect(validateConfigWriteValue(hostConfigSchema, 'ai.leftMaxWakes', 0).ok).toBe(false);
  expect(validateConfigWriteValue(hostConfigSchema, 'ai.leftMaxWakes', -1).ok).toBe(false);
  expect(validateConfigWriteValue(hostConfigSchema, 'ai.leftMaxWakes', 2.5).ok).toBe(false);
  expect(validateConfigWriteValue(hostConfigSchema, 'ai.leftMaxWakes', 'many').ok).toBe(false);
  // No mark on it: `ai` is the leash root and the read is per landing.
  expect(configMarks(hostConfigSchema, 'ai.leftMaxWakes')).toMatchObject({ maySet: null, maySave: null, restart: false });
});
```

- [ ] **Step 2: Run it**

Run: `bun test src/config/__tests__/config.test.ts`
Expected: FAIL — `ai.leftMaxWakes` is an unrecognised key / validates `false`.

- [ ] **Step 3: Implement** — add to `src/config/schema.ts`, right after `peerFollowUp`:

```ts
    // A session the chat has left (headless, conversation.ts `takeInbox`) starts at
    // most this many turns of its own from its inbox between two messages from the
    // person; unset — LEFT_MAX_WAKES (25). Read on every landing.
    leftMaxWakes: z.number().int().positive().optional(),
```

And to `KEY_DEFAULTS` in `src/loader/tools-core.ts`:

```ts
  'ai.leftMaxWakes': '25 — a session the chat has left starts at most this many turns of its own from its inbox between two messages from the person — a task\'s result, a subagent\'s answer, a child\'s question, a peer message, the end of the model\'s own background shell. When the budget is spent the landing is a row and a note says so; the session on screen has no cap. config set ai.leftMaxWakes 10 lowers the budget',
```

- [ ] **Step 4: Run it** — `bun test src/config/__tests__/config.test.ts` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/config/schema.ts src/loader/tools-core.ts src/config/__tests__/config.test.ts
git commit -m "feat(config): ai.leftMaxWakes — the budget a left session's follow-up turns spend"
```

---

### Task 2: One budget, one gate — a left session follows its inbox on its own

**Files:**
- Modify: `src/assistant/conversation.ts` — `MAX_WAKES` (:36), `send` (:1893), `mayWake`/`wakeCapped` (:2495-2523), `takeInbox` (:2529-2611)
- Modify: `src/assistant/registry.ts:438-445` (`reclaim`)
- Test (new): `src/__tests__/left-followup.rig.test.ts`
- Test (flip): `src/__tests__/peer-delivery.rig.test.ts:283-304`

**Interfaces:**
- Consumes: `ai.leftMaxWakes` (Task 1).
- Produces: `export const LEFT_MAX_WAKES = 25`; `Conversation.resetLeftWakes(): void`; private `leftMax()`, `mayStartInboxTurn()`.

- [ ] **Step 1: Write the failing tests** in the new `src/__tests__/left-followup.rig.test.ts`:

```ts
// A session the chat has left: what lands in its inbox starts a turn on its own, the
// budget `ai.leftMaxWakes` bounds it, and a message from the person resets it.
import { afterEach, expect, test } from 'bun:test';
import type { Conversation } from '../assistant/conversation.ts';
import type { InboxItem } from '../assistant/conversation-types.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

afterEach(() => closeRigs());

const resultItem = (text: string, quiet = false): InboxItem =>
  ({ kind: 'result', from: { key: 'c1', label: 'scout', what: 'subagent' }, text, quiet });
const notes = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'note').map((m) => String(m.content));

// A conversation the chat leaves while one of its turns is held: kept loaded, headless.
async function leftWhileBusy(rig: Rig, model: ScriptedModel): Promise<Conversation> {
  const at = rig.conv;
  void at.send('go');
  await rig.until(() => model.held, 5_000);
  const { left, outcome } = rig.switchTo();
  expect(left).toBe(at);
  expect(outcome).toBe('kept');
  expect(at.headless).toBe(true);
  model.release();
  await rig.until(() => !at.busy, 5_000);
  return at;
}

test('a task\'s result starts a follow-up turn in a session the chat has left', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ text: 'Read.' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true } });
  const at = await leftWhileBusy(rig, model);
  at.deliver(resultItem('scout finished:\nall good'));
  await rig.until(() => model.requests.length === 2, 5_000);
  await rig.idle();
  expect(at.api.some((m) => m.role === 'bg' && String(m.content).includes('all good'))).toBe(true);
  expect(notes(at)).toEqual([]);
});

test('a left session stops at ai.leftMaxWakes turns in a row; the next landing is a row and a note says so', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ text: 'a' }], [{ text: 'b' }], [{ text: 'c' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 2 } });
  const at = await leftWhileBusy(rig, model);
  for (const text of ['one', 'two']) {
    const before = model.requests.length;
    at.deliver(resultItem(`scout finished:\n${text}`));
    await rig.until(() => model.requests.length === before + 1, 5_000);
    await rig.idle();
  }
  at.deliver(resultItem('scout finished:\nthree'));
  await rig.until(() => at.inbox.length === 0, 5_000);
  expect(model.requests.length).toBe(3);
  expect(notes(at)).toContain('left — the model was woken 2 times in a row without a message from you, so it reads this with your next message');
  expect(at.rows().some((m) => m.role === 'bg' && String(m.content).includes('three'))).toBe(true);
});

test('a message from the person resets the left budget', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ text: 'a' }], [{ text: 'back' }], [{ text: 'b' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 1 } });
  const at = await leftWhileBusy(rig, model);
  at.deliver(resultItem('scout finished:\none'));
  await rig.until(() => model.requests.length === 2, 5_000);
  await rig.idle();
  at.deliver(resultItem('scout finished:\ntwo'));
  await rig.until(() => at.inbox.length === 0, 5_000);
  expect(model.requests.length).toBe(2); // the budget of 1 is spent
  void at.send('back');
  await rig.until(() => model.requests.length === 3, 5_000);
  await rig.idle();
  at.deliver(resultItem('scout finished:\nthree'));
  await rig.until(() => model.requests.length === 4, 5_000);
});

test('the session on screen has no cap: every landing starts its turn even with ai.leftMaxWakes: 1', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'hi' }], [{ text: 'a' }], [{ text: 'b' }], [{ text: 'c' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 1 } });
  await rig.conv.send('hi');
  await rig.idle();
  for (let i = 1; i <= 3; i++) {
    rig.conv.deliver(resultItem(`scout finished:\nr${i}`));
    await rig.until(() => model.requests.length === i + 1, 5_000);
    await rig.idle();
  }
  expect(notes(rig.conv)).toEqual([]);
});
```

- [ ] **Step 2: Run them**

Run: `bun test src/__tests__/left-followup.rig.test.ts`
Expected: the first three FAIL (no turn starts — `model.requests.length` stays 1, the inbox lands as a row); the fourth passes.

- [ ] **Step 3: Implement in `src/assistant/conversation.ts`**

1. Replace the constant at :36:

```ts
// How many turns in a row a session the chat has left may start from its inbox
// without a message from the person (`ai.leftMaxWakes` overrides it).
export const LEFT_MAX_WAKES = 25;
```

2. Replace `private wakeRun = 0;` (:2497) with a counter on the home session and the predicate:

```ts
  // The turns a left session has started from its inbox since the person last wrote
  // there; read on the home session (the session the conversation belongs to).
  private leftWakes = 0;
  private leftMax(): number {
    const v = (this.deps.config().ai as { leftMaxWakes?: unknown } | undefined)?.leftMaxWakes;
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : LEFT_MAX_WAKES;
  }
  // May this conversation start a turn from its inbox now? A session on screen
  // always may; a left one (`headless`) spends one budget for its whole tree.
  private mayStartInboxTurn(): boolean {
    const home = this.homeSession();
    return !home.headless || home.leftWakes < home.leftMax();
  }
  resetLeftWakes(): void { this.leftWakes = 0; }
```

3. `mayWake` (:2510-2518) — drop the cap, `home.headless` and the "shown" clause; mark `mayWake`'s comment present-tense without the counter:

```ts
  // May the end of a shell the model started start a turn of the model by itself? A
  // session, or a subagent the person started under one; idle and with no question
  // drawn (`inboxHeld`, checked by the caller). Whether a left session has budget
  // left is `mayStartInboxTurn`'s question, not this one.
  private mayWake(): boolean {
    if (this.kind !== 'session' && (this.spawnedBy ?? 'model') !== 'person') return false;
    const home = this.homeSession();
    // A question or y/n drawn in the session above holds a subagent's wake too.
    return !(this !== home && (home.question || home.confirm));
  }
```

Delete `wakeCapped()` (:2519-2523).

4. `takeInbox` (:2539-2611) — replace the gate block with:

```ts
    const home = this.homeSession();
    const cap = home.leftMax();
    const may = this.mayWake();
    // ... `starts`, `idle`, `shellEnds`, `mayFollow` stay as they are ...
    const wantsTurn = mode === 'turn' && idle.length < this.inbox.length && this.inbox.some((i) => starts(i) && mayFollow(i));
    const capped = wantsTurn && !this.mayStartInboxTurn();
    const turn = wantsTurn && !capped;
    const woken = turn && this.inbox.filter(starts).every((i) => i.from.what === 'shell');
    if (turn && !trigger) home.leftWakes++;
```

(keep `trigger` as it is — it skips the budget on both sides).

Then the shell branch: keep `if (woken || (capped && shellEnds.length > 0))`, drop the `away` variable and its `why` clause, and word the capped case as:

```ts
      const how = woken ? 'waking the model' : `left — the model was woken ${cap} times in a row without a message from you`;
      // toast: `${endTold ? `${id} — ${how}` : `${end} — ${how}`}`
      // note (woken): `${names} ended — waking the model`
      // note (capped): `${names} ended — left — the model was woken ${cap} times in a row without a message from you, so it reads this with your next message`
```

And after that branch, add the non-shell capped landing:

```ts
    if (capped && shellEnds.length === 0) {
      const line = `left — the model was woken ${cap} times in a row without a message from you, so it reads this with your next message`;
      try { this.deps.showMessage(line); } catch { /* a toast is never fatal */ }
      this.noteRow(line);
    }
```

Delete the old `if (woken) this.wakeRun++;`.

5. `send` (:1893): `if (!opts?.fromInbox && !opts?.hostAsk && !opts?.origin) this.homeSession().leftWakes = 0;`

6. `src/assistant/registry.ts` `reclaim` (:438-445): add `c.resetLeftWakes();` beside `c.headless = false;`.

- [ ] **Step 4: Run the new file**

Run: `bun test src/__tests__/left-followup.rig.test.ts` → PASS.

- [ ] **Step 5: Flip the peer test** `src/__tests__/peer-delivery.rig.test.ts:280-304` — a target the chat left now starts its turn. Rewrite it:

```ts
// (e) A target the chat LEFT takes the landing and starts its follow-up turn: the
// turn it runs goes on to its end, then the peer landing wakes one more turn.
test('a target the chat left takes the landing and starts its follow-up turn', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ text: 'Seen.' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, peerFollowUp: true } });
  const at = rig.conv;
  void at.send('go'); // the target works while the message arrives
  await rig.until(() => model.held);
  sendToPeer(at, 'First Sibling', 'after you left');
  await wait(450);
  expect(bgRows(at)).toEqual([]); // it waits in the inbox for the turn's end
  const { left, outcome } = rig.switchTo(); // the chat leaves it — kept while it works
  expect(left).toBe(at);
  expect(outcome).toBe('kept');
  model.release();
  await rig.until(() => bgRows(at).length === 1 && model.requests.length === 2, 5_000);
  await rig.idle();
  theRow(bgRows(at), 'after you left');
  expect(at.api.filter((m) => m.role === 'bg')).toHaveLength(1);
  // Quiescent, the watch parks it, and the row is kept in its session.
  await rig.until(() => at.closed, 5_000);
  const s = rig.sessionFile(at.sessionId!)!;
  expect(s.messages.map((m) => String((m as { content?: unknown }).content ?? ''))).toContain(bgRows(at)[0]!);
});
```

Run: `bun test src/__tests__/peer-delivery.rig.test.ts` → PASS.

- [ ] **Step 6: Commit**

```bash
git add src/assistant/conversation.ts src/assistant/registry.ts src/__tests__/left-followup.rig.test.ts src/__tests__/peer-delivery.rig.test.ts
git commit -m "feat(chat): a left session starts its follow-up turns from the inbox, within ai.leftMaxWakes"
```

---

### Task 3: A child's question reaches the model in a left session

**Files:**
- Modify: `src/assistant/conversation.ts:2169-2184` (`routeParentAsk` and its comment)
- Test: `src/__tests__/ask-parent.rig.test.ts` (new test at the end)

**Interfaces:**
- Consumes: `answerChild(id, text)` (:2224), `scheduled(rig, spec)` (:31-37), `settledAll` (:26).
- Produces: nothing new — `routeParentAsk` stops refusing a headless destination.

- [ ] **Step 1: Write the failing test** — append to `src/__tests__/ask-parent.rig.test.ts`:

```ts
test('a model-started child\'s ask_parent reaches a session the chat has left and wakes its turn', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'look');
  sub.script([{ hold: true }, { tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  model.script([{ hold: true }, { text: 'Read it.' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true } });
  const session = rig.conv;
  scheduled(rig, spec('scout', 'look', { by: 'model' }));
  await rig.until(() => sub.held, 5_000);
  const { left, outcome } = rig.switchTo(); // left while the child works
  expect(left).toBe(session);
  expect(outcome).toBe('kept');
  expect(session.headless).toBe(true);
  session.deliver({ kind: 'result', from: { key: 'c1', label: 'scout', what: 'subagent' }, text: 'scout finished:\nlooked', quiet: false });
  model.release(); // the held turn ends; the inbox turn wakes the left session
  await rig.until(() => model.held, 5_000);
  sub.release(); // the child's turn asks; the question lands in the session's inbox
  await rig.until(() => model.requests.some((r) => !system(r).includes("The person's task: look") && JSON.stringify(r.messages).includes('which one?')), 5_000);
  model.release();
  await rig.until(() => !session.busy, 5_000);
});
```

- [ ] **Step 2: Run it**

Run: `bun test src/__tests__/ask-parent.rig.test.ts`
Expected: FAIL — no request carries `which one?` (the child got `NO_ANSWER` on the spot).

- [ ] **Step 3: Implement** — in `routeParentAsk` (:2175-2184) drop `to.headless`:

```ts
    const followUp = (to.deps.config().ai as { backgroundFollowUp?: unknown } | undefined)?.backgroundFollowUp !== false;
    if (!followUp) return { answer: NO_ANSWER, by: 'none' };
```

Update its comment (:2169-2174): a question to a conversation is delivered to its inbox and waits for `answer_child` — also when that conversation is left (`ai.backgroundFollowUp` off, or no conversation above, still gives `NO_ANSWER` on the spot).

- [ ] **Step 4: Run it**

Run: `bun test src/__tests__/ask-parent.rig.test.ts` → PASS. If the script is not matched as written, adjust the `when` predicate to the shape `ScriptedModel` sees (the session's requests have no `The person's task:` line).

- [ ] **Step 5: Add the cap case** to the same file (the Review Focus's item 3):

```ts
test('at the budget a child\'s question lands as a row and the child gets the no-answer text', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'look');
  sub.script([{ hold: true }, { tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  model.script([{ hold: true }, { text: 'go done' }], [{ text: 'a' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 1 } });
  const session = rig.conv;
  scheduled(rig, spec('scout', 'look', { by: 'model' }));
  await rig.until(() => sub.held, 5_000);
  void session.send('go');
  await rig.until(() => model.held, 5_000);
  const { left, outcome } = rig.switchTo(); // left while the turn runs and the child works
  expect(left).toBe(session);
  expect(outcome).toBe('kept');
  session.deliver({ kind: 'result', from: { key: 'c1', label: 'scout', what: 'subagent' }, text: 'scout finished:\nlooked', quiet: false });
  model.release(); // the turn ends and the inbox spends the one turn of the budget
  await rig.until(() => model.requests.filter((r) => !system(r).includes("The person's task: look")).length === 2, 5_000);
  await rig.until(() => !session.busy, 5_000);
  sub.release(); // the child asks: the budget is spent, so the question lands as a row
  await settledAll(rig);
  expect(results(sub.requests.at(-1))).toEqual([NO_ANSWER]);
  expect(session.inbox).toEqual([]);
  expect(session.rows().some((m) => m.role === 'bg' && String(m.content).includes('which one?'))).toBe(true);
});
```

Assert: the child's next tool result is `NO_ANSWER`, the session's inbox is empty, and the session's `rows()` carry the question as a row. (If the script's hold counts do not line up with the turn sequence, adjust the hold placements — not the assertions.)

- [ ] **Step 6: Commit**

```bash
git add src/assistant/conversation.ts src/__tests__/ask-parent.rig.test.ts
git commit -m "feat(chat): a child's question to a left session waits for the woken turn instead of NO_ANSWER"
```

---

### Task 4: Shell ends in — and under — a left session

**Files:**
- Modify: `src/assistant/conversation.ts` (only if step 3 finds a leftover — `mayWake` was already cut in Task 2)
- Test: `src/__tests__/shell-background.rig.test.ts:122-168`
- Test: `src/__tests__/subagent-shell-wake.rig.test.ts:109-152`
- Test: `src/__tests__/left-followup.rig.test.ts` (add the shell case)

**Interfaces:**
- Consumes: `LEFT_MAX_WAKES`, `ai.leftMaxWakes`, the cap note wording from Task 2.

- [ ] **Step 1: Flip the three tests in `shell-background.rig.test.ts:122-168`**

Each of these used `rig.conv` in a `bgApi(rig)` call AFTER `rig.switchTo()` — `rig.conv` is now the NEW session, so read the left one instead: `const bg = (c: Conversation) => c.api.filter((m) => m.role === 'bg').map((m) => String(m.content));` (or re-use `bgApi` with `{ conv: left } as unknown as Rig` as the file already does at :133). Each test's model script already has a spare turn (`[{ text: 'should not be asked' }]`) for the woken follow-up.

- `'a session the chat has left does not wake: the end lands as a row and waits for the person'` (:122) → `'a session the chat has left wakes for the end of the model\'s shell'`: keep the setup verbatim; replace the tail with
  ```ts
  await rig.until(() => model.requests.length === 2, 5_000);
  await rig.idle();
  expect(bg(left)).toHaveLength(1);
  expect(left.rows().some((m) => m.role === 'note' && String(m.content) === 'sh-1 ended — waking the model')).toBe(true);
  ```
- `'a headless session does not wake even when the host still names it as the one on screen'` (:139) → `'a headless session wakes for the end of the model\'s shell even when the host still names it as the one on screen'`: keep the setup, replace the tail with `await rig.until(() => model.requests.length === 2, 5_000); await rig.idle();`.
- `'a session that is not the one on screen does not wake, though the chat has not left it'` (:154) → `'a session that is not the one on screen still wakes for its shell'`: keep the setup, replace the tail with `await rig.until(() => model.requests.length === 2, 5_000); await rig.idle();` and keep `other.close('exit')`.

- [ ] **Step 2: Rewrite the three tests in `subagent-shell-wake.rig.test.ts:109-152` and drop its `MAX_WAKES` import (:8 — the file does not type-check until this is gone); update the header comment (:1-4) to say: a staying subagent is woken by the end of a job its model started (only a model-started job, idle, no question drawn, `ai.backgroundFollowUp` on) wherever its session is — a session on screen has no cap, a left one spends `ai.leftMaxWakes` (25, unset). A task, and a subagent the model started, are not woken.**

- `'after ${MAX_WAKES} woken turns in a row the next end only lands'` (:109) → `'a subagent on screen has no wake cap: every end in a row starts its turn'`: `const { model, rig, child } = await resting({ leftMaxWakes: 1 }, Array.from({ length: 3 }, () => [{ text: 'Seen.' }]));` then loop `for (let i = 1; i <= 3; i++) { const before = requestsOf(model); job(child, `echo n${i}`); await rig.until(() => requestsOf(model) === before + 1, 5_000); await answered(rig, child); }` and assert `seen.map((s) => s.woke)` is `[true, true, true]`.
- `'a subagent under a session the chat has left sleeps with it'` (:128) → `'a subagent under a session the chat has left wakes while the budget lasts'`: keep the setup, assert `expect(rig.switchTo().outcome).toBe('kept')`, then `await rig.until(() => requestsOf(model) === before + 1, 10_000)` and `expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain('<shell-end');`. Drop the `child.resume?.('go on')` lines.
- `'a subagent under a session that is not the one on screen sleeps, though the chat has not left it'` (:142) → `'a subagent under a session that is not the one on screen still wakes for its shell'`: keep the setup, replace the tail with `await rig.until(() => requestsOf(model) === before + 1, 5_000);` and keep `other.close('exit')`.

- [ ] **Step 3: Add the left-session shell cap test** to `src/__tests__/left-followup.rig.test.ts`: copy `strays`, `job` and `wakes` from `shell-background.rig.test.ts:12-33`/`subagent-shell-wake.rig.test.ts:37-43` (with their afterEach cleanup of strays), then:

```ts
test('a left session spends its budget on shell ends: the next end lands as a row with a note', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ text: 'one' }], [{ text: 'two' }]);
  const rig = conversationRig(model, { ai: { leftMaxWakes: 1 } });
  const at = rig.conv;
  void at.send('go');
  await rig.until(() => model.held, 5_000);
  const seen = wakes(at);
  const { left, outcome } = rig.switchTo(); // left while the turn runs: kept, headless
  expect(left).toBe(at);
  expect(outcome).toBe('kept');
  const j1 = job(at, 'echo first');
  await j1.wait(5_000);
  model.release(); // the held turn ends; the shell end in the inbox wakes a turn, spending the budget
  await rig.until(() => model.requests.length === 2, 5_000);
  await rig.idle();
  const j2 = job(at, 'echo second');
  await j2.wait(5_000);
  await rig.until(() => at.rows().some((m) => m.role === 'bg' && String(m.content).includes('echo second')), 5_000);
  await rig.idle();
  expect(model.requests.length).toBe(2); // the budget of 1 is spent
  expect(seen.map((s) => s.woke)).toEqual([true, false]);
  expect(at.rows().some((m) => m.role === 'note' && String(m.content) === 'sh-2 ended — left — the model was woken 1 time in a row without a message from you, so it reads this with your next message')).toBe(true);
});
```

Adjust only the hold/wait placements if a real timing needs it — never loosen the assertions. A left session at rest is parked at once, so the session must have work when the chat leaves it (`held` turn or a running job).

Run: `bun test src/__tests__/shell-background.rig.test.ts src/__tests__/subagent-shell-wake.rig.test.ts src/__tests__/left-followup.rig.test.ts` → PASS.

- [ ] **Step 4: Grep for other tests that pin the old rule** — `grep -rn "MAX_WAKES\|headless" src/__tests__ src/assistant/__tests__`; a test that still asserts a left session stays quiet belongs to this change: flip it with the behaviour it pins, never by loosening an assertion. Also fix the stale comment in `src/assistant/__tests__/conversation-turn.test.ts:345` (it names `mayWake, MAX_WAKES`). (The whole suite runs once at the end, on the controller's word.)

- [ ] **Step 5: Commit**

```bash
git add src/assistant/conversation.ts src/__tests__/shell-background.rig.test.ts src/__tests__/subagent-shell-wake.rig.test.ts src/__tests__/left-followup.rig.test.ts
git commit -m "test(chat): shell ends wake a left session within its budget; the on-screen cap is gone"
```

---

### Task 5: Docs and specs say the new rule

**Files:**
- Modify: `docs/usage.md` (:247, :257, :271-276, :290, :389, :1425)
- Modify: `docs/internal/agents/ask-children-spec.md` (:193, :394, :761-776, :787, :805)
- Modify: `docs/internal/agents/sessions-journal-spec.md` (:644, :842, :852, :872, :900-923)
- Modify: `docs/internal/agents/shell-jobs-spec.md` (:153-179)
- Modify: `AGENTS.md` (:801, and the bullet on a plugin's inbox post if it still says a left session starts no turn)

**Interfaces:** none — prose and contract lines only.

- [ ] **Step 1:** In each file replace the "a conversation nobody draws starts no turn" rule with the new one: a conversation the chat has left starts its follow-up turns from the inbox (results, child questions, peer messages, shell ends) within `ai.leftMaxWakes` (25) turns between two messages from the person; a message from the person or taking the session back resets the count; at the cap the landing is a row with a note and a toast; the session on screen has no cap. Delete the `MAX_WAKES` mentions where the on-screen cap was meant.

- [ ] **Step 2:** Grep for stale wording:
  `grep -rn "MAX_WAKES\|starts no turn\|does not wake\|headless" AGENTS.md docs/usage.md docs/internal/agents/`
  Expected: every remaining hit either describes a different thing (a one-shot prompt is a headless conversation; a parked session's landing rows) or is one of the lines you rewrote.

- [ ] **Step 3: Commit**

```bash
git add AGENTS.md docs/usage.md docs/internal/agents/
git commit -m "docs: a left session follows its inbox on its own, within ai.leftMaxWakes"
```

---

## Self-review

- **Spec coverage:** G1 (every landing wakes, left or on screen) — Tasks 2, 3, 4; G2 (no wake counter on screen) — Task 2 (`wakeRun`/`MAX_WAKES` gone) and Task 4 tests; G3 (left budget 25, `ai.leftMaxWakes`, resets, cap note+toast, pipeline exempt) — Tasks 1, 2; G4 (child's question to a left session) — Task 3; G5 (parks when quiescent) — the flipped peer test and the left shell test both end at `at.closed`.
- **Review Focus:** item 1 → Task 2's `leftMax()` lenient read, tested in Task 1's refusals and by the unset path; item 2 → Task 2's cap test (one result per turn); item 3 → Task 3 step 5; item 4 → covered by the existing `inboxHeld` tests, unchanged; item 5 → the trigger exemption survives in `takeInbox` (`trigger` skips the budget) — add one assertion to Task 2's cap test if the builder finds the trigger path easy to reach through the pipeline rig; item 6 → Task 4's subagent test under a left session.
- **Type consistency:** `LEFT_MAX_WAKES`, `leftWakes`, `leftMax()`, `mayStartInboxTurn()`, `resetLeftWakes()`, `ai.leftMaxWakes` — one spelling each, used in Tasks 1–4.
- **Names chosen by the plan:** `src/__tests__/left-followup.rig.test.ts`; note/toast text `left — the model was woken N times in a row without a message from you, so it reads this with your next message`; shell note `${names} ended — left — …`.
