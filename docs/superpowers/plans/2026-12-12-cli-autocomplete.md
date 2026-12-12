# CLI Shell Autocomplete Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the `flow-assist` CLI shell autocomplete in zsh, bash and fish: a
dynamic `__complete` seam that answers candidate words, and a `completion` subcommand
that prints the per-shell glue calling it.

**Architecture:** One pure candidate engine (`src/cli/completion.ts`) mirrors the
argv grammar `parseCli` dispatches on and reuses `completeConfigCommand`
(`src/config/commands.ts`) for `flow-assist config …`, so the shell and the in-app `:`
line cannot disagree about key completion. `main` wires two subcommands: hidden
`__complete <prior words…> <prefix>` prints one candidate per line (exit 0 always —
a completion must never break the shell), and `completion <zsh|bash|fish>` prints a
static script whose Tab hook runs `__complete`. Data words (config keys from the
config + schema, plugin names from the plugin dirs, schedule ids from the registry)
come through injectable providers; a Tab press never loads plugin code, never
touches the network, and never writes anything.

**Tech Stack:** TypeScript (NodeNext, strict), Bun test.

**Spec:** Decided in conversation (2026-12-12), no separate design doc — the human
partner opted for immediate development. Approaches considered: (a) static per-shell
completion scripts with baked-in word lists — simple, but goes stale exactly where
completion pays (config keys, plugin names, schedule ids); (b) **dynamic `__complete`
callback + thin per-shell scripts — chosen**, one source of truth with `parseCli`, a
subprocess per Tab is cheap; (c) delegate to the in-app completion machinery
entirely — it is line/caret oriented (`CompleteResult`) and not an argv protocol;
reusing only its key completer keeps the overlap without the mismatch.

## Global Constraints

- Comments and docs in English; code style and comment voice match the surrounding
  code (present tense, says what the code does, no history).
- `__complete` is read-only and offline: no plugin code is imported, no registry
  fetch, no trust records written, no daemon contacted.
- `__complete` exits 0 and prints nothing when it has no candidates — never a usage
  error, never output the shell would insert as garbage.
- The retired `--daemon` is never offered as a candidate.
- Docs updated in the same commit: `printUsage`, `docs/usage.md` (CLI section),
  `AGENTS.md` (CLI subcommands paragraph), `CHANGELOG.md` (Unreleased).

## Review Focus

- A prompt that starts with a subcommand word: `flow-assist completion` is now a
  subcommand, not a one-shot prompt — the parse test pins which argv still parse as
  `prompt`, and the completion word is the only new collision.
- The empty prefix after a trailing space (every `X <TAB>` case) must complete the
  next position, not re-filter the previous word — the engine takes prefix as its
  own argument precisely to keep this unambiguous.
- A completion of a value with spaces in one shell word (zsh quoted words, fish
  tokens): the shell glue must not re-split candidate text and must never shell-expand
  it — a candidate carrying `$(…)`, `~` or a glob is inserted literally or not at all,
  never run or expanded at a Tab press. On the way in, fish's `commandline -xpc`
  already EXCLUDES the token being completed (`commandline -ct` is where it lives), so
  the glue drops no prior word.
- `__complete` under a shells' broken invocation (no args, a lone prefix): prints at
  most the top-level words, still exit 0.
- Config key completion must offer schema keys before they are set (host
  `hostConfigSchema` walk), matching `completeConfigCommand`'s in-app behaviour.

---

### Task 1: The pure candidate engine

**Files:**
- Create: `src/cli/completion.ts`
- Test: `src/cli/__tests__/completion.test.ts`

**Interfaces:**
- Consumes: `completeConfigCommand(text, config?, configSchema?)` from
  `src/config/commands.ts` (returns `{ candidates: string[] }` plus fields we ignore).
- Produces (Tasks 2–3 rely on this exactly):
  ```ts
  export type CompletionData = {
    config?: unknown;                    // the loaded config object
    pluginNames?: readonly string[];     // names for plugins install|trust|remove|update
    scheduleIds?: readonly string[];     // ids for schedule remove|history
  };
  export function completionCandidates(
    prior: readonly string[],  // words after `flow-assist`, before the cursor
    prefix: string,            // the word being completed (may be '')
    data?: CompletionData,
  ): string[];
  ```

- [ ] **Step 1: Write the failing test** (`src/cli/__tests__/completion.test.ts`)

  One test per grammar position, named after the command line it completes. The
  assertions (exact values from the grammar in `src/main.ts`):

  ```ts
  import { completionCandidates } from '../completion';

  test('top level completes the subcommand words and the flags that precede a prompt', ...)
    completionCandidates([], '') containing 'config','plugins','schedule','pipeline',
      'serve','completion','help','version','--help','-h','--version','-v','--allow-writes'
      and NOT '--daemon'
  test('top level filters by prefix', ...)
    completionCandidates([], 'pl') sorted ['pipeline','plugins']  (prefix 'pl' matches both)
  test('a first word that is no subcommand is a prompt: no candidates', ...)
    completionCandidates(['fix', 'my'], 'bu') === []
  test('config completes its subcommand words', ...)
    completionCandidates(['config'], '') === ['get','set','unset','migrate-theme','help']
  test('config get completes config keys from the data', ...)
    completionCandidates(['config', 'get'], 'ui.m', { config: {} }) offers 'ui.mouse',
      'ui.marks' — whatever hostConfigSchema paths exist; assert `toContain('ui.mouse')`
      and that every candidate starts with 'ui.m'
  test('config set with --session still completes keys', ...)
    completionCandidates(['config','set','--session'], 'ai.', { config: {} }) — all
      candidates start with 'ai.' and it contains 'ai.model'
  test('plugins completes its verbs', ...)
    completionCandidates(['plugins'], '') contains exactly ['ls','list','install','trust','remove','update']
  test('plugins trust completes plugin names from the data', ...)
    completionCandidates(['plugins','trust'], 'm', { pluginNames: ['mcp','gitlab'] }) === ['mcp']
  test('plugins verbs offer --yes beside the names', ...)
    completionCandidates(['plugins','trust'], '--', { pluginNames: ['mcp'] }) === ['--yes']
  test('serve completes its flags, and one verb spoken takes the others away', ...)
    completionCandidates(['serve'], '') === ['--stop','--restart','--reload','-d','--detach','--force'] (any order, assert as set);
    completionCandidates(['serve','--stop'], '') === ['--force'];
    completionCandidates(['serve','--force'], '') === ['--stop','--restart','--reload','-d','--detach']
  test('schedule completes its verbs and then ids, add takes its flags', ...)
    completionCandidates(['schedule'], '') contains ['add','remove','list','ls','history'];
    completionCandidates(['schedule','remove'], '', { scheduleIds: ['s1','s2'] }) === ['s1','s2'];
    completionCandidates(['schedule','history'], 's', { scheduleIds: ['s1','s2'] }) === ['s1'];
    completionCandidates(['schedule','add'], '--') === ['--project','--tz','--seed','--param'] (plus '-p' when prefix is '-')
  test('pipeline run leaves the file to the shell', ...)
    completionCandidates(['pipeline'], '') === ['run'];
    completionCandidates(['pipeline','run'], '') === []
  test('completion names the shells', ...)
    completionCandidates(['completion'], '') === ['zsh','bash','fish']
  test('words after the CLI grammar blurs into prompt text: nothing offered', ...)
    completionCandidates(['explain','this'], '') === []
  ```

  (The implementer pins each exact candidate list from `parseCli`, `parseServeArgs`,
  `parseConfigArgs`/`CONFIG_SUBS` and `runPlugins`/`runSchedule`/`runPipeline` in
  `src/main.ts` — the grammar is the authority, this plan's lists mirror it.)

- [ ] **Step 2: Run test to verify it fails**

  Run: `bun test ./src/cli/__tests__/completion.test.ts`
  Expected: FAIL — "Cannot find module '../completion'" / `completionCandidates is not a function`

- [ ] **Step 3: Implement `completionCandidates` in `src/cli/completion.ts`**

  Dispatch on lowercased `prior[0]`, empty `prior` completing the top level. Static
  lists filter by lowercased prefix and return in grammar order. The `config` family
  joins `prior.slice(1)` + `prefix` with single spaces (so an empty prefix reads as
  the trailing space the next word sits after) and returns
  `completeConfigCommand(text, data?.config, hostConfigSchema).candidates`. Data
  lists (`pluginNames`, `scheduleIds`) filter by prefix. The engine reads no
  filesystem and no config — everything dynamic arrives in `CompletionData`.

- [ ] **Step 4: Run test to verify it passes**

  Run: `bun test ./src/cli/__tests__/completion.test.ts` — Expected: PASS

- [ ] **Step 5: Run the neighbouring suites**

  Run: `bun test ./src/cli ./src/config` — Expected: PASS (no regression in
  `completeConfigCommand`'s own tests)

- [ ] **Step 6: Commit**

  ```bash
  git add src/cli/completion.ts src/cli/__tests__/completion.test.ts
  git commit -m "feat: pure argv completion engine for the CLI"
  ```

### Task 2: `__complete` and `completion` in parseCli and main

**Files:**
- Modify: `src/main.ts` — `ParseResult`, `parseCli`, `main`'s switch, plus new
  exported runners `runComplete` and `runCompletionScript`
- Test: `src/cli/__tests__/completion-cli.test.ts`

**Interfaces:**
- Consumes: Task 1's `completionCandidates`/`CompletionData`.
- Produces (Task 3's scripts call the CLI, not these; the tests call them directly):
  ```ts
  export type CompleteDeps = {
    pluginNames?: () => Promise<readonly string[]> | readonly string[]; // default: names in the plugin dirs
    scheduleIds?: () => readonly string[];                              // default: listSchedules() ids, [] on throw
  };
  export async function runComplete(args: string[], io?: ConfigIo, deps?: CompleteDeps & { config?: unknown }): Promise<void>;
  export function runCompletionScript(args: string[], io?: ConfigIo): void;
  ```
  `parseCli` gains `{ cmd: 'complete'; args: string[] }` for the word `__complete`
  and `{ cmd: 'completion'; args: string[] }` for the word `completion`
  (case-insensitively, like every other subcommand word).

- [ ] **Step 1: Write the failing tests** (`src/cli/__tests__/completion-cli.test.ts`)

  ```ts
  test('parseCli classifies the two completion subcommands')
    parseCli(['completion', 'zsh']) → { cmd: 'completion', args: ['zsh'] }
    parseCli(['__complete', 'config', '']) → { cmd: 'complete', args: ['config', ''] }
    // anything else is still what it was:
    parseCli(['completionism is a school']) → { cmd: 'prompt', args: ['completionism is a school'] }
  test('runCompletionScript prints a script per shell and refuses an unknown one')
    for shell of zsh|bash|fish: runCompletionScript([shell], io) writes ONE line containing
      '__complete' on out; unknown shell ('nu'): out empty, err names `completion zsh|bash|fish`,
      process.exitCode === 2 (saved and restored like cli.test.ts does)
  test('runComplete prints one candidate per line and never fails')
    await runComplete(['plugins', 'trust', ''], io, { pluginNames: () => ['mcp'], scheduleIds: () => [] })
    → out lines === ['mcp'], exitCode untouched
    await runComplete([], io, ...) with no args → out empty (a lone prefix is what it completes)
  ```
  (Exact candidates asserted through the engine; these tests pin the argv → engine
  wiring, the stdout contract, and exit codes.)

- [ ] **Step 2: Run test to verify it fails**

  Run: `bun test ./src/cli/__tests__/completion-cli.test.ts` — Expected: FAIL:
  `runComplete`/`runCompletionScript` are not exported from `../../main`.

- [ ] **Step 3: Implement in `src/main.ts`**

  `parseCli`: add the two words before the prompt fallback (after `pipeline`).
  `runComplete(argv, io, deps)`: `prefix = argv.at(-1) ?? ''`, `prior = argv.slice(0, -1)`;
  data providers default to: `loadConfig()` for `config`, the union of directory
  entries of `availableDir`/`enabledDir` (try/catch → []) for plugin names,
  `listSchedules()` ids in try/catch → [] for schedule ids; every provider failure
  degrades to empty, never exits non-zero. Print candidates one per line on `io.out`.
  `runCompletionScript(args, io)`: `args[0]` selects the script (Task 3's export);
  unknown/missing shell → `io.err('flow-assist completion: the shell must be zsh, bash or fish')`
  + `printUsage(io.err)`? No — one refusal line only, exit 2. `main`'s switch dispatches
  both; `complete` skips `configStartupNotes` and every gate (add the cmd to neither
  the notes list nor `gateLlmConfig` paths).

- [ ] **Step 4: Run test to verify it passes**

  Run: `bun test ./src/cli/__tests__/completion-cli.test.ts` — Expected: PASS

- [ ] **Step 5: Real-process smoke (spawn the CLI like cli.test.ts does)**

  Add/keep one spawn assertion in the same test file: `bun src/cli.ts __complete plugins trust ''`
  (with its own `XDG_CONFIG_HOME`) prints nothing the test can rely on but exits 0 —
  run it, assert exit 0.

- [ ] **Step 6: Commit**

  ```bash
  git add src/main.ts src/cli/__tests__/completion-cli.test.ts
  git commit -m "feat: __complete and completion subcommands on the CLI"
  ```

### Task 3: The shell scripts

**Files:**
- Create: `src/cli/completion-scripts.ts` — `completionScript(shell: string): string | null`
  returning the zsh/bash/fish script or null for an unknown shell.
- Test: `src/cli/__tests__/completion-scripts.test.ts`

**Interfaces:**
- Consumes: the `__complete` contract: `flow-assist __complete <prior words…> <prefix>`;
  the empty prefix is passed as an explicit empty argument.
- Produces: `completionScript(shell): string | null` (Task 2's `runCompletionScript`
  prints `completionScript(args[0])`).

- [ ] **Step 1: Write the failing test**

  ```ts
  test('every script calls __complete with prior words and the prefix')
    zsh:  heredoc contains '#compdef flow-assist' and `compadd`, reads `${words[CURRENT]}`
          as the prefix and `words[2,$((CURRENT-1))]` as prior words
    bash: `complete -F` on `_flow_assist`, prior words `COMP_WORDS` without the current
          one (slice to `COMP_CWORD-1`) and the prefix `"${COMP_WORDS[COMP_CWORD]}"`
    fish: `complete -c flow-assist` (no `-f` — an empty answer leaves the shell's file
          completion), takes `commandline -xpc` tokens minus the command name as the
          prior words and `commandline -ct` as the prefix — `-xpc` already excludes the
          in-progress token, so no token is dropped after the fact
  test('an unknown shell has no script')
    completionScript('nu') === null
  ```
  (The assertions are the protocol markers each script must carry, not snapshots.)

- [ ] **Step 2: Run test to verify it fails** — `bun test ./src/cli/__tests__/completion-scripts.test.ts`
  Expected: FAIL — module not found.

- [ ] **Step 3: Implement `completionScript` in `src/cli/completion-scripts.ts`**

  Three template strings, minimal and commented in English. Each passes the prefix as
  a quoted argument (an empty prefix MUST reach `__complete` as an empty word). zsh
  guards its `compdef` call on `compdef` existing (works both via `#compdef`/fpath and
  via `eval "$(flow-assist completion zsh)"`).

- [ ] **Step 4: Run test to verify it passes**

- [ ] **Step 5: Syntax-check the real scripts**

  Run: `zsh -n <(bun -e '...print completionScript("zsh")')`, `bash -n` likewise;
  `fish -n` when fish is installed (skip when not). Expected: exit 0.

- [ ] **Step 6: Commit**

  ```bash
  git add src/cli/completion-scripts.ts src/cli/__tests__/completion-scripts.test.ts
  git commit -m "feat: zsh/bash/fish completion scripts for flow-assist"
  ```

### Task 4: The docs in the same commit as the feature completes

**Files:**
- Modify: `src/main.ts` (`printUsage`), `docs/usage.md` (CLI section, near the
  `flow-assist serve …` bullet list), `AGENTS.md` (the CLI paragraph's Subcommands
  list), `CHANGELOG.md` (Unreleased)

- [ ] **Step 1: One usage line in `printUsage`**

  `flow-assist completion <zsh|bash|fish>   Print a shell completion script
                                          (eval "$(flow-assist completion zsh)")`

- [ ] **Step 2: `docs/usage.md`** — a short "Shell completion" subsection: what it
  completes (subcommands, flags, config keys, plugin names, schedule ids) and the one
  line per shell to install it (zsh eval or fpath `_flow-assist`; bash `source`;
  fish `source`).

- [ ] **Step 3: `AGENTS.md`** — add `completion <zsh|bash|fish>` to the Subcommands
  list and one clause naming `__complete` as the read-only completion seam the shell
  scripts call; keep "Any other arg is a one-shot `<prompt>`" true.

- [ ] **Step 4: `CHANGELOG.md` Unreleased** — one entry in the file's voice.

- [ ] **Step 5: Full verification**

  Run: `bun run typecheck && bun test ./src ./scripts ./packages` — Expected: PASS.

- [ ] **Step 6: Commit**

  ```bash
  git add src/main.ts docs/usage.md AGENTS.md CHANGELOG.md
  git commit -m "docs: shell completion for the flow-assist CLI"
  ```
