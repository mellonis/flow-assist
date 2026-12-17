# Dictation — host side (wire, daemon relay, TUI state) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire verbs, a daemon-side dictation broker, and the TUI's dictation state so `ctrl+l` starts a live-transcribed recording whose partials stream into the chat field and whose final lands as editable text — with flow-assist-menubar as the (later, separate plan) dictation client.

**Architecture:** The TUI's `BrainClient` gains a `dictate()` verb answered by a new daemon module, `src/server/dictate-broker.ts`: a registry of dictation-capable peers (declared at `hello`), one holder, request-id-matched round-trips in the screen-broker's image, and partial fan-out as `dictatePartial` brain events. The chat's recording state is a pure module the component wires to keys, the status strip, and the field span.

**Tech Stack:** TypeScript 7 (native tsc, NodeNext, strict), Bun 1.4, zod 4 (`@flow-assist/wire`), bun test.

**Spec:** `docs/superpowers/specs/2026-12-17-dictation-menubar-design.md` — the plan argues from it; executors read both.

## Global Constraints

- Additive wire only: new verbs and event kinds, **no dialect bump**; a wagon-1 client that never sends them keeps working, and an unknown op is refused by name by the existing door.
- Every line the daemon writes to a socket passes the redaction choke point (`redactDeep` / `redactSecrets`) — the targeted sends of this feature are no exception.
- **One microphone machine-wide**: the first connected peer that declares dictation holds it; later declarers are noted and idle. A second `start` while a recording is active is refused by name ("already recording — started by …").
- The stop→final leg is bounded: `DICTATE_FINAL_MS = 60_000`, unref'd timers, the screen-broker's pattern.
- A partial is **display only**: never journaled, never sent, never kept — only the final text lands in the field as editable text.
- Text is inserted through the one paste path (`{ name: 'paste', text }`) — a multi-line transcript cannot send and cannot fire a binding.
- The daemon never stores or transcodes audio; the wire carries text only.
- `HOST_API` is **not** bumped: nothing here changes the object a plugin receives (the chat's keys table is the host's own defaults, not the plugin contract).
- Comments describe the code as it is, in English, present tense; no history comments.
- Per-file tests: `bun test <file>`. The full gate is a release certificate — do not run it between tasks.

## Review Focus

The five ways this bites a person, most likely first — each pinned by a named test in its owning task:

1. **A partial arrives after cancel/stop** — a late event must not resurrect the recording state or the field span; the request it names is already settled. Pinned: Task 2 `late partial after the final settles nothing`, Task 5 `a late partial or final settles nothing`.
2. **Two dictation-capable clients connect** (a dev build beside an installed menubar) — only the first connected records; the second stays idle and a start while held is refused naming the holder. Pinned: Task 2 `second declarer is idle while the first holds`.
3. **The dictation client's connection drops mid-recording** — the pending asker's stop fails with a readable note, never a hang past the bound; the holder's seat is released so the next declarer can take it. Pinned: Task 2 `holder leaving fails the pending stop`.
4. **The asking client leaves mid-recording** — the daemon cancels upstream so no mic stays hot with nobody to receive the text. Pinned: Task 2 `asker leaving cancels the recording`.
5. **The partial span eats the person's typed text** — the span replaces only its own range; text before and after the cursor at dictation start is untouched by every refresh. Pinned: Task 6 `the span refreshes in place and never touches the text around it`.

---

### Task 1: The wire verbs

**Files:**
- Modify: `packages/wire/src/wire.ts` (request union ~line 689-760, `HelloRequest` at 1073, `BrainEvent` union ~line 470-486)
- Test: `packages/wire/src/__tests__/wire.test.ts`

**Interfaces:**
- Consumes: the existing `request()` helper, `BrainEvent` loose-object pattern.
- Produces (Task 3 and Task 4 parse these; Task 2 imports the types):
  - `DictateRequest` — `request({ op: z.literal('dictate'), action: z.enum(['start', 'stop', 'cancel']) })` (`.meta({ id: 'DictateRequest' })`), added to the request union export.
  - `HelloRequest` gains `dictation: z.boolean().optional()` — the mark a dictation-capable client declares on its greeting.
  - `DictateResultRequest` — `request({ op: z.literal('dictateResult'), request: z.string(), kind: z.enum(['accepted', 'partial', 'final', 'error']), text: z.string().optional(), capped: z.boolean().optional(), error: z.string().optional() })`.
  - `BrainEvent` gains two kinds: `{ type: 'dictateControl'; request: string; action: 'start' | 'stop' | 'cancel'; language: z.string().optional() }` (daemon → the holding peer only) and `{ type: 'dictatePartial'; request: string; text: string }` (daemon → the asking peer only). Additive members of the loose-object union, each with a `.meta({ id: …, description: … })` in the file's established voice.

- [ ] **Step 1: Write the failing tests** — in `packages/wire/src/__tests__/wire.test.ts`, following the file's existing parse/round-trip style:

```ts
test('dictate round-trips: action required, language rides control only', () => {
  expect(DictateRequest.parse({ op: 'dictate', action: 'start' })).toEqual({ op: 'dictate', action: 'start' });
  expect(() => DictateRequest.parse({ op: 'dictate' })).toThrow();          // no action
  expect(() => DictateRequest.parse({ op: 'dictate', action: 'rewind' })).toThrow(); // closed enum
});
test('hello carries the dictation mark, absent stays wagon-1', () => {
  expect(HelloRequest.parse({ op: 'hello' })).toEqual({ op: 'hello' });
  expect(HelloRequest.parse({ op: 'hello', dictation: true }).dictation).toBe(true);
});
test('dictateResult closes kind; partial needs text', () => {
  expect(DictateResultRequest.parse({ op: 'dictateResult', request: 'dictate-1', kind: 'partial', text: 'hi' })).toBeTruthy();
  expect(() => DictateResultRequest.parse({ op: 'dictateResult', request: 'd', kind: 'partial' })).toThrow(); // text required on partial/final
});
test('the two brain events parse and are additive', () => {
  expect(BrainEvent.parse({ type: 'dictateControl', request: 'dictate-1', action: 'stop' })).toBeTruthy();
  expect(BrainEvent.parse({ type: 'dictatePartial', request: 'dictate-1', text: 'hi' })).toBeTruthy();
});
```

  Adjust assertion style to the file's helpers; the parse matrix is the contract.

- [ ] **Step 2: Run** `bun test packages/wire/src/__tests__/wire.test.ts` — expected: FAIL (names not defined).
- [ ] **Step 3: Implement** the four additions above in `packages/wire/src/wire.ts`. If a `partial`/`final` text requirement cannot be expressed in the loose-object idiom cleanly, make `text` optional on the schema and require it in the broker — note the choice in the schema description either way.
- [ ] **Step 4: Run** `bun test packages/wire/src/__tests__/` — expected: PASS (the baseline JSON in `wire-1-baseline.json` is dialect 1; these are dialect-current additions — run `bun test packages/wire/src/__tests__/compat.test.ts` too and keep it green).
- [ ] **Step 5: Commit** — `git add -A && git commit -m "wire: the dictate verbs — start/stop/cancel, the hello mark, partial and control events"`

### Task 2: The dictate broker

**Files:**
- Create: `src/server/dictate-broker.ts`
- Test: `src/server/__tests__/dictate-broker.test.ts`

**Interfaces:**
- Consumes: nothing from the daemon — pure module, peers enter as a narrow interface.
- Produces (Task 3 wires it; Task 6's state module mirrors its vocabulary):

```ts
export const DICTATE_FINAL_MS = 60_000;
export interface DictatePeer { send(line: string): void }
export type DictateAnswer =
  | { ok: true }
  | { ok: true; text: string; capped?: boolean }
  | { ok: false; error: string };

export function createDictateBroker(deps: {
  // Targeted push to ONE peer, redaction applied by the caller (the daemon's door).
  control: (peer: DictatePeer, ev: { type: 'dictateControl'; request: string; action: 'start' | 'stop' | 'cancel'; language?: string }) => void;
  // Fan-out to the asking peer.
  partial: (peer: DictatePeer, ev: { type: 'dictatePartial'; request: string; text: string }) => void;
  now?: () => number;        // test clock seam
  waitMs?: number;           // test bound; production DICTATE_FINAL_MS
}): {
  declare(peer: DictatePeer): 'held' | 'taken';   // hello mark: first connected holds
  release(peer: DictatePeer): void;               // connection left
  dictate(peer: DictatePeer, action: 'start' | 'stop' | 'cancel', language?: string): Promise<DictateAnswer>;
  result(peer: DictatePeer, body: { request: string; kind: 'accepted' | 'partial' | 'final' | 'error'; text?: string; capped?: boolean; error?: string }): boolean;
};
```

  Semantics the tests pin: `start` from a peer with no seat when nobody declares → `{ ok: false, error: 'flow-assist-menubar is not connected — dictation runs on the menu bar app.' }`; `start` when a recording is active → `{ ok: false, error: 'already recording — started by …' }` (the holder named); `start` accepted → the holder hears `dictateControl(start, language)`, the asker's promise waits; the holder's `accepted` result settles it `{ ok: true }`; `final` settles a waiting stop `{ ok: true, text, capped? }`; `partial` fans only to that request's asker, only while it waits; `error` settles the waiting promise `{ ok: false, error }`. `release(holder)` fails every pending asker promise `{ ok: false, error: 'flow-assist-menubar left — the recording ended.' }` and frees the seat; `release(asker)` sends `dictateControl(cancel)` upstream and drops its waits. Silence past the bound resolves the pending promise `{ ok: false, error: '… did not answer in time' }` (screen-broker's wording discipline) and clears the wait.

- [ ] **Step 1: Write the failing tests** — `src/server/__tests__/dictate-broker.test.ts`, fake peers as `{ send: (line) => lines.push(line) }`. Cover, one test each: start with no declarer; start accepted reaches exactly the holder with the language; second declarer is idle while the first holds; second start while active is refused naming the holder; partial reaches only the asker; final settles the stop with text and `capped`; error settles as failure; late partial after the final settles nothing (no throw, no fan-out); holder leaving fails the pending stop and frees the seat (a subsequent start reaches the new declarer); asker leaving sends cancel upstream; silence past `waitMs` resolves the refusal; cancel discards the wait and tells the holder.
- [ ] **Step 2: Run** `bun test src/server/__tests__/dictate-broker.test.ts` — expected: FAIL (module missing).
- [ ] **Step 3: Implement** `src/server/dictate-broker.ts` — one Map per waiting asker request (`{ peer, resolve, timer }`), one `holder: DictatePeer | null`, a `seq` for `dictate-N` request ids, the shape above. Bodies are yours; the tests are the contract.
- [ ] **Step 4: Run** `bun test src/server/__tests__/dictate-broker.test.ts` — expected: PASS.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "server: the dictate broker — one holder, request-matched round-trips, partial fan-out"`

### Task 3: The daemon wiring

**Files:**
- Modify: `src/server/daemon.ts` (broker construction near the screen broker ~line 377-396; `hello` at ~line 805; the request switch at ~line 776; `peerLeft` at ~line 352)
- Test: `src/server/__tests__/daemon-dictate.test.ts` (new; the fake-peer-over-socket style of `daemon-push.test.ts`)

**Interfaces:**
- Consumes: Task 1's verbs, Task 2's broker.
- Produces: on the wire — `dictate` answered from the broker, `dictateResult` answered `{}` and forwarded, `dictateControl`/`dictatePartial` pushed to exactly one peer, redacted.

- [ ] **Step 1: Write the failing tests** — two real socket clients: a fake menubar whose first frame is `{ op: 'hello', v: 2, dictation: true }` and a fake TUI. Cover: hello with the mark answers normally (a wagon-1 hello without it also answers — regression); TUI `dictate start` → the menubar hears exactly one `dictateControl(start)` (not a broadcast) with the daemon's `dictate.language` config value injected as `language` when set; menubar `dictateResult(accepted)` → the TUI's start replies `{ ok: true }`; menubar `dictateResult(partial)` → the TUI receives one `dictatePartial` event on its events stream; menubar `dictateResult(final)` → the TUI's stop replies `{ text }`; the menubar's socket closing mid-recording → the TUI's pending stop resolves with the readable refusal; the TUI closing mid-recording → the menubar receives `dictateControl(cancel)`; a second declaring client is registered idle (its start is refused naming the holder) and takes over after the first leaves; a start with `dictate.language` unset sends no `language` field.
- [ ] **Step 2: Run** `bun test src/server/__tests__/daemon-dictate.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** in `src/server/daemon.ts`: construct the broker beside the screen broker with `control`/`partial` as redacted targeted `peer.send`s; `hello` reads `req.dictation === true` → `broker.declare(peer)`; `case 'dictate'` → `broker.dictate(peer, req.action, languageFromConfig)` where `languageFromConfig` reads `config.dictate?.language` (Task 6 adds the key — read it defensively now: `undefined` when absent); `case 'dictateResult'` → `broker.result(peer, req)`; `peerLeft(peer)` → `broker.release(peer)`.
- [ ] **Step 4: Run** `bun test src/server/__tests__/` — expected: PASS (existing suites stay green — the peer changes touch `hello` and `peerLeft` only additively).
- [ ] **Step 5: Commit** — `git add -A && git commit -m "daemon: the dictate door — declare at hello, relay start/stop/cancel, fan partials to the asker"`

### Task 4: The client verb

**Files:**
- Modify: `src/server/protocol.ts` (`BrainClient` interface at line 911; `BrainEvent` union re-export), `src/server/client.ts` (SocketBrainClient's request plumbing), `src/server/local.ts` (LocalBrainClient's refusal)
- Test: `src/server/__tests__/client-dictate.test.ts` (the fake-daemon style of `client.test.ts`)

**Interfaces:**
- Consumes: Task 1's wire shapes, Task 3's daemon answers.
- Produces (Task 6 consumes): `BrainClient.dictate(action: 'start' | 'stop' | 'cancel'): Promise<DictateAnswer>` where `DictateAnswer` is re-exported from the broker module; `dictatePartial` events flow to `events(fn)` subscribers untouched.

- [ ] **Step 1: Write the failing tests** — with the file's fake-daemon harness: `dictate('start')` sends one line `{ op: 'dictate', action: 'start', n }` and resolves from the matching reply; the daemon's refusal (`ok: false, error`) resolves `{ ok: false, error }` in the caller's words; a `dictatePartial` push reaches `events()` subscribers as a typed event; `LocalBrainClient.dictate` resolves `{ ok: false, error: 'dictation runs with the daemon — no menubar is reachable from an in-process brain.' }` without touching the socket.
- [ ] **Step 2: Run** `bun test src/server/__tests__/client-dictate.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** — `SocketBrainClient` gains the verb through its existing request/reply engine; `LocalBrainClient` returns the refusal; `BrainClient` declares it optional (`dictate?`) so any other implementer keeps compiling.
- [ ] **Step 4: Run** `bun test src/server/__tests__/client.test.ts src/server/__tests__/client-dictate.test.ts` — expected: PASS.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "client: the dictate verb — wire round-trip on the socket, a readable refusal in-process"`

### Task 5: The dictation state module

**Files:**
- Create: `src/runtime/dictation-state.ts`
- Test: `src/runtime/__tests__/dictation-state.test.ts` (create the directory if the convention does not exist there — check `src/runtime/__tests__` first)

**Interfaces:**
- Consumes: nothing — pure.
- Produces (Task 6 wires it):

```ts
export type DictationPhase = 'idle' | 'recording' | 'final';
export interface DictationState {
  phase: DictationPhase;
  startedAt: number | undefined;   // recording only — the status line's 0:07
  span: { start: number; end: number } | undefined;  // the field range the partial owns
  note: string | undefined;        // the readable failure, shown in the field's place
}
export type DictationEvent =
  | { t: 'key'; now: number }                       // the dictate key or Enter while recording
  | { t: 'cancelKey' }                              // Esc
  | { t: 'started' } | { t: 'startRefused'; error: string }
  | { t: 'partial'; text: string; input: string; cursor: number }
  | { t: 'final'; text: string; capped?: boolean; input: string; cursor: number }
  | { t: 'failed'; error: string }
  | { t: 'down' };                                  // the client's connection dropped
export function reduceDictation(s: DictationState, ev: DictationEvent): {
  state: DictationState;
  input?: string; cursor?: number;   // present when the field text must move
};
```

  Rules the tests pin: `key` in `idle` → emit nothing; the component decides to call `client.dictate('start')` (the module is not the network); `started` in `idle` → `recording` with `startedAt`, empty span; `partial` in `recording` → replace `input.slice(span)` with `text` and re-point the span, cursor rides the new end; a `partial` before any span (first one) inserts at the cursor; an **empty partial keeps the previous span text** (never collapses it); `final` → the span becomes `text`, phase `idle`, span cleared; `cancelKey` in `recording` or `final` → phase `idle`, the span **removed** from the input (the text around it closes up), cursor at the span's start; `failed`/`startRefused`/`down` → phase `idle`, span removed, `note` set; every event in `idle` but `key`/`started`/`startRefused`/`failed` is ignored — **a late partial or final settles nothing** and returns the state unchanged. The text around the span is byte-identical before and after any refresh.

- [ ] **Step 1: Write the failing tests** — one per rule above; the around-text identity assertions use exact strings with the span in the middle (`'before ' + partial + ' after'`).
- [ ] **Step 2: Run** `bun test src/runtime/__tests__/dictation-state.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** — one pure function, no imports beyond types.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "runtime: the dictation state machine — span replace, cancel removes, late events settle nothing"`

### Task 6: The chat's dictation surface

**Files:**
- Modify: `src/plugins/assistant.ts` — the `keys` defaults (line 341: add `dictate: 'ctrl+l'`), the key dispatch beside `attachPanel` (~line 5157) and `paste` (~line 5014), the status strip hint (~line 5370), the component's state hooks
- Modify: `src/config/schema.ts` — `dictate: z.object({ language: z.string().optional() }).optional()` on `hostConfigSchema` (the person's key; **not** model-settable — no mark)
- Test: `src/__tests__/chat-dictation.e2e.test.ts` (bootApp + scripted peers, the style of `plugin-chat-command.e2e.test.ts`)

**Interfaces:**
- Consumes: Task 4's `client.dictate`, Task 5's `reduceDictation`, the `dictatePartial` events through `client.events(fn)`.
- Produces: the user-visible feature; `host.keyCap('dictate')` renders the binding everywhere hints draw.

- [ ] **Step 1: Write the failing e2e tests** — booted app, no menubar: `ctrl+l` on an empty field shows the note "flow-assist-menubar is not connected — dictation runs on the menu bar app." in the field's place and the field keeps every key (nothing is swallowed, nothing inserted). With text typed, the same key leaves the text untouched. (`client.dictate` is the in-process refusal from Task 4 — the note path needs no fake menubar; the happy path is proven by Tasks 2-5 and this task's unit seam.)
- [ ] **Step 2: Run** `bun test src/__tests__/chat-dictation.e2e.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement the wiring** in `src/plugins/assistant.ts` — a `useReducer`-shaped hook over `reduceDictation` (state + a `ui.useRef` for the input/cursor it touches); in the key dispatch: `isKey(host.keys.dictate, key)` or Enter **while `phase !== 'idle'`** acts (start → `client.dictate('start')`; recording → `client.dictate('stop')`; final → ignored, already settled); Esc while recording/final → `client.dictate('cancel')` and the reducer's `cancelKey`; **every other key while `phase === 'recording'` is swallowed** (return `true`, nothing reaches the editor) — exactly the settled claim; subscribe `client.events` for `dictatePartial` → reducer `partial` with the current input/cursor, then write `input`/`cursor` back through the same setters the paste path uses; the status strip renders `● rec m:ss` from `startedAt` while recording and `… transcribing` in `final`; the note renders dim in the field's place until the next key. The language never leaves the daemon (Task 3 injects it).
- [ ] **Step 4: Run** `bun test src/__tests__/chat-dictation.e2e.test.ts && bun test src/plugins/__tests__/ -t dictation` — expected: PASS (add a small unit test beside the chat's existing key-table tests pinning `host.keys.dictate` defaults to `['ctrl+l']` and that `config.keys.dictate` rebinds it — `buildKeys` already does this; the test is the pin).
- [ ] **Step 5: Commit** — `git add -A && git commit -m "chat: ctrl+l dictates — live partials in the field, the final snaps, every failure says its name"`

### Task 7: Docs and the changelog

**Files:**
- Modify: `docs/usage.md` (a "Dictation" section: the key, the states, what lands where, the menubar requirement), `docs/config.md` (`dictate.language` under the config keys, `keys.dictate` under the keybindings), `CHANGELOG.md` (under `## Unreleased`, one bullet per user-visible change: the key, the streaming field behavior, the language key, the note wording)

- [ ] **Step 1: Write** the three edits — the docs' established voice, present tense, no history.
- [ ] **Step 2: Run** `bun run typecheck` — expected: PASS (docs-only, but the run is cheap insurance after the series).
- [ ] **Step 3: Commit** — `git add -A && git commit -m "docs: dictation — the key, the states, the language key"`

## Self-review notes

- Spec coverage: the flow's steps 1-7 map to Tasks 6 (1, 5, 6), 3+2 (2-4), 5 (the span), 4 (the client), 7 (the language key); the settled calls land in Tasks 2 (one client, bounds, drop), 3 (language injection), 5 (claimed keys' consequences for the span), 6 (the claim itself). The menubar's half of the wire is Task 1's schemas — its own plan follows this one.
- Review-focus items 1-5 each carry their named test in Tasks 2, 5, and 6.
- The web plan and the menubar plan are separate documents, per the scope check.
