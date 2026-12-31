import { z } from 'zod';
import { themeSchema } from '../playback/palette-config.js';

// ─── What the model may change ───────────────────────────────────────────────
// Config is the person's, and much of it is the model's own leash, so a key is
// read-only to the model unless its schema node says otherwise. Two marks, each a zod
// registry, so a mark is typed and cannot be set by accident through a stray
// `description`; the node opts in with `.register(modelMaySet, { reason })`:
// - `modelMaySet` — the model may change the key for the session (`config_set`,
//   scope `session`: gone at exit);
// - `modelMaySave` — it may also write it to config.local.json (scope `saved`). It
//   counts only beside `modelMaySet`: a save is the wider change.
// `reason` is shown to the model beside the key (`config_schema`). A plugin marks the
// keys of its own `configSchema` with the same registries, handed to its builder beside
// `z` (docs/plugins.md, "The builder").
export const modelMaySet = z.registry<{ reason: string }>();
export const modelMaySave = z.registry<{ reason: string }>();
// A key whose consumer reads it only when the app starts (the backend's mouse, the
// key map, the session to continue, the model's endpoint): a value set while the app
// runs takes effect at the next start, and every `config set` says so. Such a value is
// never laid on the running app's config — it is written (or kept for the session) and
// read at the next start. A mark on a node covers every key under it.
export const appliesOnRestart = z.registry<{ reason?: string }>();

// The model's leash: the keys that decide what the model can reach — its endpoint and
// token, its tools, the shell's and the web's reach, the pipelines, triggers and
// schedules the daemon fires, the roots of a plugin. A mark on such a key, on a key
// under it, or on a key holding one (`plugins.repo` holds `plugins.repo.roots`) is
// never honoured.
const LEASH_ROOTS = ['ai', 'shell', 'web', 'fs', 'agents', 'pipelines', 'triggers', 'schedules'];
const PLUGIN_ROOTS = /^plugins\.[^.]+\.roots(\.|$)/;
export function isLeashKey(key: string): boolean {
  const parts = key.split('.');
  if (LEASH_ROOTS.includes(parts[0]!)) return true;
  if (PLUGIN_ROOTS.test(key)) return true;
  // `plugins` and `plugins.<name>` hold a plugin's roots.
  return parts[0] === 'plugins' && parts.length <= 2;
}

// The keys the DAEMON reads: the model loop (`ai`), the shell, the web, the legacy `fs`
// roots, the agent files, the sessions, the memory, the project's instructions, the
// agent workspace, the person's identity, the cache, the debug log, the pipelines, the
// triggers and the schedules. A key that holds a daemon key is one too: `plugins` and
// `plugins.<name>` hold `plugins.<name>.roots`, as on the model's leash. A client's
// `:config set` writes its own config object and file, which the running daemon does
// not see; the screen refuses these and names the CLI and `serve --reload`. Everything
// else — `ui`, `theme`, `keys`, `keycaps`, the chat's own plugin settings — is the
// client's and stays live.
const DAEMON_ROOTS = [
  'ai', 'shell', 'web', 'fs', 'agents', 'sessions', 'memory', 'project',
  'workspace', 'user', 'cache', 'debug', 'pipelines', 'triggers', 'schedules',
];
export function isDaemonKey(key: string): boolean {
  const parts = key.split('.');
  if (DAEMON_ROOTS.includes(parts[0]!)) return true;
  if (PLUGIN_ROOTS.test(key)) return true;
  // `plugins` and `plugins.<name>` hold a plugin's roots.
  return parts[0] === 'plugins' && parts.length <= 2;
}

// Why the model may change a host key, said beside it (`config_schema`).
const MOUSE = { reason: 'whether the app takes the mouse or leaves it to the terminal — undone with one command' };
const HOVER = { reason: 'whether what a click acts on is underlined under the pointer — a look, undone with one command' };
const VERBS = { reason: 'the words on the status line while the model works — a look, undone with one command' };

// ─── The model's providers (`ai.providers`) ─────────────────────────────────
// A record per endpoint: the wire it speaks, where it is, and the catalogue of models
// under it (src/assistant/llm-endpoint.ts). The fields every catalogue entry and a
// provider's `base` may carry, the full entry a catalogue model is, and the record
// itself.
const META = z.object({
  contextWindow: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  maxThinkingChars: z.number().int().positive(),
  effort: z.string(),
  reasoning: z.enum(['effort', 'toggle']),
  input: z.array(z.enum(['text', 'image'])),
});
const MODEL_ENTRY = META.extend({
  role: z.enum(['default', 'fast', 'deep']),
  name: z.string(),
});
const PROVIDER_ENTRY = z.object({
  // The mark: absence is "not the default" — `false` says nothing and is refused.
  default: z.literal(true).optional(),
  name: z.string().optional(),
  wire: z.enum(['openai', 'anthropic']).optional(),
  baseUrl: z.string().optional(),
  tokenEnv: z.string().optional(),
  base: META.partial().optional(),
  models: z.record(z.string(), MODEL_ENTRY.partial()).optional(),
});
type ProviderEntry = z.output<typeof PROVIDER_ENTRY>;

// What `ai.providers` must hold as a whole, over and above each record's own shape:
// exactly one provider marked `default: true`, and exactly one `role: 'default'`
// carrier across the whole map — the first model a conversation without one of its own
// runs, so a map carrying none is refused at load instead of resolving to nothing.
// Several models MAY carry the same other role, within one provider or across
// providers: the roles are a request's vocabulary, and a run that asks for a class
// walks the ladder to whatever its provider holds.
const invariants = (val: Record<string, ProviderEntry>, ctx: z.RefinementCtx): void => {
  const marked = Object.entries(val).filter(([, p]) => p.default === true).map(([id]) => id);
  if (marked.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'ai.providers marks none — exactly one provider must carry default: true' });
  } else if (marked.length > 1) {
    ctx.addIssue({ code: 'custom', message: `ai.providers marks ${marked.length} defaults (${marked.join(', ')}) — exactly one` });
  }
  // The first model — what a conversation without one of its own runs.
  const firsts = Object.entries(val).flatMap(([pid, p]) =>
    Object.entries(p.models ?? {}).filter(([, m]) => m.role === 'default').map(([mid]) => `${pid}/${mid}`));
  if (firsts.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'ai.providers marks no first model — one model must carry role: default' });
  } else if (firsts.length > 1) {
    ctx.addIssue({ code: 'custom', message: `ai.providers marks ${firsts.length} first models (${firsts.join(', ')}) — at most one` });
  }
};

export const hostConfigSchema = z.object({
  cache: z.object({ enabled: z.boolean() }).optional(),
  // Bound when the app starts (`buildKeys`).
  keys: z.record(z.string(), z.union([z.string(), z.array(z.string())])).register(appliesOnRestart, {}).optional(),
  // Resolved into the palette when the app starts.
  theme: themeSchema.register(appliesOnRestart, {}).optional(),
  debug: z.object({ logTools: z.boolean() }).optional(),
  ai: z.object({
    // Where the model is (`src/assistant/llm-endpoint.ts`): one record per endpoint, each
    // naming its wire, its base URL and the variable its token is read from, with a
    // `models` catalogue under it. A ref names what a conversation runs —
    // `<provider>/<id>`, or a bare id on the record marked `default: true`. A ref is
    // `id/model` where `id` is a key of `ai.providers`; a bare id is the provider marked
    // `default: true`. An id is a plain word — a dot or a slash in it would make it
    // unaddressable through the dot-key config CLI and silently degrade what a model ref
    // (`<id>/<model>`) parses to. Exactly one record is marked and one model carries
    // `role: 'default'` (the invariants above); the endpoint changes together or not at
    // all — laid on a running app one key at a time, the next request would send the old
    // token to a new host — so the whole node waits for the next start.
    providers: z.record(z.string().regex(/^[^./]+$/), PROVIDER_ENTRY, { error: 'a provider id is a plain word — no "." or "/" in it' }).superRefine(invariants).register(appliesOnRestart, {}).optional(),
    stream: z.boolean().optional(),
    // The ceiling on one answer, sent to the provider as `max_tokens` on both wires
    // (`answerCeiling`, src/assistant/llm-endpoint.ts): this key over everything, else the
    // model's own `ai.providers.<id>.models.<m>.maxTokens`, else the room its window leaves
    // after what the conversation last sent (at most 32000, at least 1024).
    maxTokens: z.number().int().positive().optional(),
    // How the model is asked to think (the Anthropic wire): `adaptive` — the current
    // models' only thinking mode — or a fixed `budgetTokens` for older ones (at least
    // 1024, and it counts against the ceiling). Unset: the request says nothing and the
    // model's own default holds.
    thinking: z.object({ adaptive: z.boolean().optional(), budgetTokens: z.number().int().min(1024).optional() }).optional(),
    // The window of a model the catalogue does not name, in tokens — the API cannot be
    // asked for it. `ai.providers.<id>.models.<m>.contextWindow` is a named model's (the
    // provider's `base` carries one for the whole catalogue); the chat's `ctx N%` and
    // `/context` measure against whichever the conversation's model resolves to
    // (200000 otherwise).
    contextWindow: z.number().int().positive().optional(),
    language: z.string().optional(),
    assistantLanguage: z.string().optional(),
    // Read when the tool registry is assembled, at start.
    disabledTools: z.array(z.string()).register(appliesOnRestart, {}).optional(),
    // 'onDemand' (default): a request carries the core tools in full and an index of
    // the rest, which the model loads by name (src/assistant/tool-loading.ts). 'all':
    // every tool in full on every request.
    toolLoading: z.enum(['all', 'onDemand']).optional(),
    // Steers the MODEL to emit several tool calls in one message: sent as
    // `parallel_tool_calls` on the OpenAI-compatible wire only while tools are active.
    // Unset sends nothing and the provider's own default holds; on the Anthropic wire
    // it is a no-op (src/assistant/agent.ts, the body assembly).
    parallelToolCalls: z.boolean().optional().describe('unset — the model is not steered: no parallel_tool_calls field is sent and the provider\'s own default holds; true — the model is asked to emit several tool calls in one message on the OpenAI-compatible wire (sent only while tools are active; a no-op on the Anthropic wire); false — one tool call per message. The person\'s, read with every turn'),
    // The HOST may execute a round's independent read-only tool calls concurrently
    // (src/assistant/agent.ts, the tool-call loop): on unless false — writes, every
    // pre-execution refusal and the host's own shell tools (one shared cwd) stay
    // sequential; false returns the sequential walk for the whole turn.
    parallelRuns: z.boolean().optional().describe('true — the host may run a round\'s independent read-only tool calls concurrently (writes and the host\'s own shell tools stay sequential, each write with its own y/n); false — one call after another. On by default; the person\'s, read with every turn'),
    // A background task's result lands in the chat when the running turn ends, and
    // one turn follows for everything that landed (src/assistant/conversation.ts,
    // `Conversation.takeInbox`); `false` keeps the results as rows, read with the next message.
    backgroundFollowUp: z.boolean().optional(),
    // A message a peer session sends lands the same way
    // (src/assistant/conversation.ts, `Conversation.takeInbox`): `false` keeps it as
    // the row it is, read with the next message; unset — it follows
    // `ai.backgroundFollowUp`'s value — and `true` starts one follow-up turn even
    // where `ai.backgroundFollowUp` is off.
    peerFollowUp: z.boolean().optional(),
    // A session the chat has left (headless, conversation.ts `takeInbox`) starts at
    // most this many turns of its own from its inbox between two messages from the
    // person; unset — LEFT_MAX_WAKES (25). Read on every landing.
    leftMaxWakes: z.number().int().positive().optional(),
    // How deep a chain of background tasks may go (default 2).
    subagentDepth: z.number().int().min(1).optional(),
    // The reviewer seat behind a completion claim (src/assistant/reviews.ts), taken up
    // by a turn's claim-review hook (src/assistant/conversation-turn.ts): 'on' — a
    // claim-shaped final answer is fixed to name the verdict the session record holds,
    // read only from the record, and on a record miss the host routes exactly one
    // `@reviewer` run and the claim names the verdict that run returns ("claimed, not
    // verified" where no trusted file can run or the review left no verdict); 'ask' —
    // the same naming, with the person's one y/n before the routed run, and a no
    // leaving the answer exactly as written; 'off', the default — every answer is kept
    // exactly as the model wrote it. Naming a verdict already in the record costs no
    // run and needs no question under either.
    reviewer: z.enum(['off', 'ask', 'on']).optional(),
    // The cap on ONE tool result before it joins the model's history (default 40000
    // characters, src/assistant/tool-result-cap.ts). A longer result is cut, the head
    // kept and a short tail, with a note naming how much was cut. Display — a view, the
    // tool trail — is never capped, only what is sent. A plugin tool may declare its
    // own `maxResultChars` (docs/plugins.md), clamped to a hard ceiling (200000).
    toolResultMaxChars: z.number().int().positive().optional(),
    // Images the person attaches in the chat (src/assistant/images.ts): on unless
    // `enabled` is false (a model that cannot take them), the largest file sent as it
    // is (5 MB — a bigger one is refused, never shrunk), how many one message carries (4).
    images: z.object({ enabled: z.boolean(), maxBytes: z.number().int().positive(), maxPerMessage: z.number().int().positive() }).partial().optional(),
    // Bulky content — an attached image, a `!command`'s output, a tool result over
    // `minChars` (4096) — goes to the model in full in its own turn and as a stub it can
    // `recall` afterwards (src/assistant/recall.ts). Stubs are applied in batches: when
    // the context passes `threshold` (0.5 of the window the conversation measures
    // against) or every `everyTurns` turns (10; 0 — the threshold alone). `enabled:
    // false` sends everything in full.
    recall: z.object({ enabled: z.boolean(), threshold: z.number().positive().max(1), minChars: z.number().int().positive(), everyTurns: z.number().int().min(0) }).partial().optional(),
    // A request that fails for a reason that passes (a 429, a 5xx, an overloaded or
    // unreachable provider) is made again before anything of its answer was shown
    // (src/assistant/llm-retry.ts): up to `retries` repeats (10; 0 — none), `retryDelay`
    // seconds before each (3, at most 60), or the provider's own `Retry-After` when it sent one.
    retries: z.number().int().min(0).optional(),
    retryDelay: z.number().min(0).max(60).optional(),
    // The silence ceiling (src/assistant/llm-retry.ts): a request that gets NO bytes
    // fails on a clock instead of hanging the round until the person presses Esc. What
    // it covers is the quiet of the wire the bytes ride — the request being sent for the
    // fetch, the previous chunk for a stream read. A miss is network-shaped, so `retries`
    // above owns the sequel; the person's abort still ends it at once as an abort.
    silence: z.object({
      // The pause before the response's first byte is generous — a provider processing a
      // big prompt and thinking before its first token is legitimately silent for
      // minutes — and sits well short of the providers' own request limits.
      firstBytes: z.number().min(0).max(3600).optional().describe("300 — seconds of quiet allowed before the answer's first byte (0 — no ceiling): a provider processing a big prompt and thinking before its first word is legitimately silent for minutes. When it passes, the request fails as a hung stream and is made again under ai.retries"),
      // Once the bytes have begun, both wires stream their thinking or keep a quiet
      // comment going as they work; a minute of quiet there is a dead link, not a slow
      // model, and the round is freed to fail (and repeat) instead of waiting forever.
      betweenBytes: z.number().min(0).max(3600).optional().describe('60 — seconds of quiet allowed between two bytes once the answer has begun (0 — no ceiling): a stream that started and then went silent for a minute is a dead link, not a slow model. When it passes, the request fails as a hung stream and is made again under ai.retries'),
    }).optional().describe('the silence ceiling: how long a model request may say nothing before the host fails it as a hung stream — see firstBytes and betweenBytes. The person\'s, read with every request'),
    // What bounds one turn (src/assistant/rounds.ts): at most `maxRounds` requests
    // (150; 0 — no cap) and `maxTurnTokens` tokens spent across them (2000000, the
    // cached part of each prompt not counted; 0 — no budget). Whichever is reached first
    // ends the turn, and the chat offers ⏎ continue.
    maxRounds: z.number().int().min(0).optional(),
    maxTurnTokens: z.number().int().min(0).optional(),
    // The round cap of a background task, in place of `maxRounds` (12; 0 — no cap, the
    // token budget alone bounds it).
    taskRounds: z.number().int().min(0).optional(),
    // Before a request that would pass `threshold` (0.8) of the window in use, the chat
    // compacts the conversation into a handoff first — the /compact path, its row marked
    // `auto` — at a request boundary, never between a call and its result
    // (src/assistant/compaction.ts). `enabled: false` leaves it to /compact alone.
    autoCompact: z.object({ enabled: z.boolean(), threshold: z.number().min(0.5).max(0.95) }).partial().optional(),
  }).optional(),
  user: z.object({ name: z.string().optional(), login: z.string().optional() }).optional(),
  // `mouse` reports the mouse to the app: the wheel scrolls the conversation, and a drag
  // selects text inside one pane and copies it on release (flowtty's copy-on-select —
  // the terminal's clipboard sequence, else pbcopy / wl-copy / xclip / xsel). On by
  // default. `config set ui.mouse false` gives the mouse back to the terminal, whose own
  // selection takes whole screen rows, borders included; `/copy` in the chat copies an
  // answer with no mouse at all.
  // `hover` (with the mouse on; on by default) reports the pointer's moves too, so what a
  // click acts on — a fold line in the chat, a row of the session picker or a command's
  // panel — is underlined under it (src/config/mouse.ts). `config set ui.hover false`
  // keeps the mouse and drops the motion reports, for a terminal or a link that feels them.
  // `verbs` — the words the chat's status line picks from while the model works (one
  // per request, src/assistant/verbs.ts); an empty list keeps the built-in ones.
  // `theme` — the appearance the app draws in (src/playback/theme-mode.ts): `system`
  // follows the terminal's own light/dark scheme (the default), `light` and `dark` pin
  // one whatever the terminal says. The person's own appearance: no mark for the model,
  // and read live — setting it repaints at once.
  ui: z.object({
    // The backend is opened with the mouse or without it when the app starts.
    mouse: z.boolean().register(modelMaySet, MOUSE).register(modelMaySave, MOUSE).register(appliesOnRestart, {}).optional(),
    hover: z.boolean().register(modelMaySet, HOVER).register(modelMaySave, HOVER).register(appliesOnRestart, {}).optional(),
    verbs: z.array(z.string()).register(modelMaySet, VERBS).register(modelMaySave, VERBS).optional(),
    theme: z.enum(['system', 'light', 'dark']).optional(),
    // `btw` — where a `/btw` side question's answer is presented (src/assistant/btw.ts):
    // `chat` (the default) as a row pair in the conversation, `dialog` in a modal over
    // it. The person's own switch, read live — no mark for the model, and setting it
    // takes effect at once.
    btw: z.enum(['chat', 'dialog']).optional(),
  }).optional(),
  // `file` — the memory list an older host kept; it is moved into the global workspace
  // once, at start (src/assistant/memory-store.ts, `migrateMemoryJson`).
  memory: z.object({ file: z.string() }).optional(),
  // The agent workspace (src/assistant/workspace.ts): `dir` is where every project's
  // workspace lives, `projects/` under the host's state by default.
  workspace: z.object({ dir: z.string() }).partial().optional(),
  // Project instruction files (src/assistant/project-instructions.ts): how many bytes
  // of each AGENTS.md ride in the prompt (`0` — the files ride whole, never cut).
  // The developer's editorial call over their own documentation: no mark for the
  // model, read live on every read of the chain.
  project: z.object({ instructionsCap: z.number().int().nonnegative() }).partial().optional(),
  // Chat sessions on disk (src/assistant/sessions.ts): where, how many are kept, and for
  // how many days a session's journal may outlast its last write (0 — as long as the
  // session). Read when the chat starts. A fresh run's first chat is a new session:
  // earlier ones are reached through /resume and the picker.
  sessions: z.object({
    dir: z.string(),
    keep: z.number().int().positive(),
    journalDays: z.number().int().nonnegative(),
    // How many conversations of this process may work at once, the chat's own turn
    // included; a turn's background tasks take max(1, maxRunning - 1) at a time.
    maxRunning: z.number().int().min(2),
  }).partial().register(appliesOnRestart, {}).optional(),
  // Legacy: `shell.roots` and `plugins.repo.roots` replace this. Still accepted and
  // read for one release —
  // as `shell.roots` by the shell, and after `plugins.repo.roots` / `shell.roots` by
  // the repo plugin — with one note in the log saying where it moved.
  fs: z.object({ roots: z.array(z.string()) }).optional(),
  // web_fetch: hosts fetched without asking (`*.example.com` for subdomains), and limits.
  web: z.object({ allowlist: z.array(z.string()).optional(), maxBytes: z.number().int().positive().optional(), timeoutMs: z.number().int().positive().optional() }).optional(),
  // Shell commands — `!command` in the chat and the model's run_command
  // (src/assistant/shell.ts): the time limit, how much of the output is kept, and
  // `roots` — the directories commands start in (the first) and may `cd` within — and
  // `autoRun`, the person's second consent that lets the auto mode's `all` answer
  // run_command (src/assistant/auto.ts) — and `passEnv`, the secret variables the
  // person lets the model's commands see (src/assistant/secrets.ts) — and `maxBackground`,
  // how many background shells run at once in the process, and `jobChars`, how many
  // characters of each one's output are kept (src/assistant/shell-job.ts). On the leash with
  // the rest of `shell`, so the model can never set either; read live, per command.
  shell: z.object({ timeoutMs: z.number().int().positive(), maxChars: z.number().int().positive(), roots: z.array(z.string()), autoRun: z.boolean(), passEnv: z.array(z.string()), maxBackground: z.number().int().positive(), jobChars: z.number().int().positive() }).partial().optional(),
  // Agent files (src/assistant/agent-start.ts): `maxAuto`, the highest auto mode an agent
  // file may run in whatever its `auto` says. On the leash: the model can never raise it.
  agents: z.object({ maxAuto: z.enum(['ask', 'reads', 'all']) }).partial().optional(),
  // Pipelines on the daemon (src/assistant/pipeline-runs.ts): how many runs work at once,
  // how many deferrals a trigger's chain may record, how long an unattended ask waits for
  // a person, how long a hand-back waits, how many run rows one source keeps, how long
  // a deferred chain rests without a trigger before it wraps up, and `disabled` — the
  // pipeline names that never fire, the person's own lever. The daemon reads them per
  // launch; the person's keys, never the model's.
  pipelines: z.object({
    disabled: z.array(z.string()),
    maxConcurrent: z.number().int().min(1),
    maxDeferrals: z.number().int().min(0),
    askWaitMs: z.number().int().positive(),
    handbackMs: z.number().int().positive(),
    keepRuns: z.number().int().positive(),
    restWaitMs: z.number().int().positive(),
  }).partial().optional(),
  // The person's trigger bindings (src/assistant/triggers.ts): one record per rule a
  // plugin's event names — the pipelines that event starts, the person's own pause flag,
  // and the project the runs start in (absent — no project). A rule name is a config path
  // segment, so it is a plain word (`config set triggers.<rule>.pipelines '[…]'` reaches
  // it); `pipelines` defaults to none — an entry with no pipelines starts nothing. On the
  // leash and a daemon root: the model never writes it, and `config set triggers.…`
  // reaches the running daemon.
  triggers: z.record(
    z.string().regex(/^[^./]+$/),
    z.object({
      pipelines: z.array(z.string()).default([]),
      paused: z.boolean().optional(),
      project: z.string().optional(),
    }),
    { error: 'a rule name is a plain word — no "." or "/" in it' },
  ).optional(),
  // Schedules on the daemon (src/assistant/schedules.ts): `disabled` — the entry ids the
  // person turned off, the person's own pause lever over a shared schedule file. On the
  // leash and a daemon root: the model never writes it, and `config set schedules.disabled
  // …` reaches the running daemon.
  schedules: z.object({ disabled: z.array(z.string()) }).partial().optional(),
  plugins: z.record(z.string(), z.unknown()).optional(),
}).passthrough();