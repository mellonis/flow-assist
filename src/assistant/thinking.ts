// The thinking effort of one request, resolved from the config in ONE place. A model's
// `ai.models.<id>.reasoning` declares the shape its gateway understands — 'effort' (one
// `reasoning_effort` field, the low/medium/high vocabulary) or 'toggle'
// (`chat_template_kwargs.enable_thinking`, the vLLM/Qwen3 family where thinking is
// switched). A gateway ignores a field it does not know without a word, so the shape is
// declared and never guessed: a model that declares none gets nothing sent
// (`thinkingOf` → undefined, `thinkingBody(undefined)` → {}), and the request is what it
// is with no thinking at all.
//
// The level of one request is the session's own override, else the `effort` default of
// the model's own entry. A toggle model maps every level but 'off' to on — a vocabulary
// richer than off|on degrades to on. An effort model passes a level of its own
// vocabulary (low/medium/high) verbatim; a word outside it — `off` is the toggle's word —
// resolves to nothing rather than rides the wire as a field the provider refuses. A
// level named nowhere — no override and no default — sends nothing whatever the shape:
// the provider's own default speaks.

export type ThinkingShape = 'effort' | 'toggle';

// Resolved for one request: shape from ai.models[model].reasoning; level from the
// session's override, else ai.models[model].effort. No shape → undefined (nothing sent).
// No level named → undefined too, whatever the shape; an effort level outside
// `EFFORT_LEVELS.effort` likewise.
export type Thinking = { shape: 'effort'; level: string } | { shape: 'toggle'; on: boolean } | undefined;

// The levels a picker may offer for a shape: ['off','on'] for toggle, ['low','medium','high'] for effort.
export const EFFORT_LEVELS: Record<ThinkingShape, readonly string[]> = {
  toggle: ['off', 'on'],
  effort: ['low', 'medium', 'high'],
};

// The word that takes a session back to the model's own thinking effort. Reserved: no
// level of any shape names it (`EFFORT_LEVELS`).
export const EFFORT_RESET = 'default';
// What a model that declares no thinking shape answers: its request carries no thinking
// field whatever the level, so there is nothing to set.
export const NO_THINKING_SHAPE = 'effort: this model declares no thinking shape — no thinking field is sent';

// The levels a session may set for a model: `EFFORT_LEVELS` of the shape its `ai.models`
// entry declares — the shape's own vocabulary, never what `thinkingOf` would make of a
// word (a toggle model maps every level but `off` to on). A model that declares no shape
// can say none: null.
export function effortChoices(ai: unknown, model: string | undefined): readonly string[] | null {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const models = (a.models && typeof a.models === 'object' ? a.models : {}) as Record<string, unknown>;
  const entry = models[(model ?? '').trim()];
  const shape = entry && typeof entry === 'object' ? (entry as { reasoning?: unknown }).reasoning : undefined;
  return shape === 'effort' || shape === 'toggle' ? EFFORT_LEVELS[shape] : null;
}

export function thinkingOf(ai: unknown, model: string | undefined, override: string | undefined): Thinking {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const id = model?.trim();
  if (!id) return undefined;
  const models = (a.models && typeof a.models === 'object' ? a.models : {}) as Record<string, unknown>;
  const entry = models[id];
  if (!entry || typeof entry !== 'object') return undefined;
  const shape = (entry as { reasoning?: unknown }).reasoning;
  if (shape !== 'effort' && shape !== 'toggle') return undefined;
  const level = effortLevel(ai, model, override);
  // A level named nowhere sends nothing, whatever the shape: only fields the config
  // declares for the model are ever added to a request.
  if (!level) return undefined;
  if (shape === 'toggle') return { shape: 'toggle', on: level !== 'off' };
  // The effort vocabulary is the guard's own: a level outside it sends nothing rather
  // than a word the provider refuses.
  return EFFORT_LEVELS.effort.includes(level) ? { shape: 'effort', level } : undefined;
}

// The thinking effort a turn runs, by NAME: the session's own override, else the
// `effort` default of the model's own entry (`ai.models.<id>.effort`). Absent when
// neither one names a level — the provider's own default runs, and a screen shows
// nothing as chosen. This is the request's effective level; `thinkingOf` maps it onto
// the shape the model declared.
export function effortLevel(ai: unknown, model: string | undefined, override: string | undefined): string | undefined {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const models = (a.models && typeof a.models === 'object' ? a.models : {}) as Record<string, unknown>;
  const entry = models[(model ?? '').trim()];
  const e = entry && typeof entry === 'object' ? (entry as { effort?: unknown }).effort : undefined;
  const level = (typeof override === 'string' && override) || (typeof e === 'string' && e) || undefined;
  return level || undefined;
}

// The request fragment: {} | { reasoning_effort: level } | { chat_template_kwargs: { enable_thinking: on } }.
export function thinkingBody(t: Thinking): Record<string, unknown> {
  if (!t) return {};
  return t.shape === 'effort' ? { reasoning_effort: t.level } : { chat_template_kwargs: { enable_thinking: t.on } };
}
