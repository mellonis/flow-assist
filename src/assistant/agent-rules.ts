// An agent file's reaction policy: the `on-ask` rules it states for the y/n and question
// pauses of its run (design 2026-12-05, "Reaction-policy envelope"). A rule NARROWS what
// a run may do without the person: it may decline any ask, accept only what the run's
// auto mode already permits, and answer a question in the run's own voice. It is scoped
// by the ask's KIND and the tool's name/pattern — never by an argument: `match` holds no
// argument key, and a pattern is tested against the tool name alone.
import { z } from 'zod';

export type OnAskKind = 'y/n' | 'question' | 'settings';
export type OnAskDo = 'decline' | 'accept' | { answer: string };
export interface OnAskMatch { tool?: string; kind?: OnAskKind; pattern?: string }
export interface OnAsk { match: OnAskMatch; do: OnAskDo }

// What an ask looks like to a rule. `text` is the block's own words (a y/n's line, a
// question's text) and is never read for a match.
export interface AskView { tool?: string; kind: string; text: string }

export const ON_ASK_KINDS = ['y/n', 'question', 'settings'] as const;

const MatchSchema = z.strictObject({
  tool: z.string().min(1).optional(),
  kind: z.enum(ON_ASK_KINDS).optional(),
  pattern: z.string().min(1).optional(),
});
const RuleSchema = z.strictObject({
  match: MatchSchema,
  do: z.union([z.literal('decline'), z.literal('accept'), z.strictObject({ answer: z.string().min(1) })]),
});
const RulesSchema = z.array(RuleSchema);

export type ParsedOnAsk = { ok: true; rules: OnAsk[] } | { ok: false; errors: string[] };

interface IssueLike { code?: string; keys?: string[]; path?: (string | number)[]; message?: string }

// The header's `on-ask` value: a JSON array of rules. Each error names the rule it is in
// and, for an unknown key, the key by name — the agent-file reader turns them into
// `path:line: message` errors of its own.
export function parseOnAsk(raw: string): ParsedOnAsk {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    return { ok: false, errors: [`on-ask is not JSON — ${e instanceof Error ? e.message : String(e)}`] };
  }
  const parsed = RulesSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((raw) => issueText(raw as IssueLike)) };
  }
  const errors: string[] = [];
  parsed.data.forEach((rule, i) => {
    const at = `on-ask rule ${i + 1}`;
    if (rule.match.kind === 'settings') {
      errors.push(`${at}: a settings rule does not exist — the settings guard is never answered by a rule`);
      return;
    }
    if (rule.do === 'accept' && rule.match.kind !== undefined && rule.match.kind !== 'y/n') {
      errors.push(`${at}: accept applies to a y/n, not a ${rule.match.kind} ask`);
    }
    if (typeof rule.do === 'object' && rule.match.kind !== undefined && rule.match.kind !== 'question') {
      errors.push(`${at}: an answer applies to a question, not a ${rule.match.kind} ask`);
    }
    if (rule.match.pattern !== undefined) {
      try { new RegExp(rule.match.pattern); } catch {
        errors.push(`${at}: pattern «${rule.match.pattern}» is not a regular expression`);
      }
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, rules: parsed.data };
}

function issueText(issue: IssueLike): string {
  const at = issue.path?.length ? ` at ${issue.path.join('.')}` : '';
  if (issue.code === 'unrecognized_keys' && issue.keys?.length) {
    const keys = issue.keys.map((k) => `"${k}"`).join(', ');
    return `on-ask: unknown key ${keys}${at} — a rule holds match and do; match holds tool, kind and pattern`;
  }
  return `on-ask: ${issue.message ?? 'invalid rule'}${at}`;
}

// One ask's answer from the rules: the first rule that ACTS on it wins. A rule scoped to
// the ask whose `do` cannot act on its kind (an `accept` of a question, an `{ answer }` of
// a y/n — the reader refuses such a file, but a policy built by hand may carry one) is
// inert: it neither answers nor blocks the search, so the next acting rule is consulted.
// A settings ask is never a rule's to answer.
export class ReactionPolicy {
  private readonly widened = new Set<OnAsk>();

  constructor(readonly rules: readonly OnAsk[] = []) {}

  ruleFor(ask: AskView): OnAsk | null {
    // The settings guard is the person's alone: a file carries no settings rule, and an
    // ask of that kind is no rule's to answer. Past it, the first rule that acts wins; a
    // scoped rule whose `do` cannot act on the kind is skipped, not a blocker.
    if (ask.kind === 'settings') return null;
    for (const rule of this.rules) {
      if (!scoped(rule.match, ask)) continue;
      if (!acts(rule.do, ask.kind)) continue;
      return rule;
    }
    return null;
  }

  // An accept beyond the mode is a widening attempt: said ONCE per rule per run, and
  // never acted on. The caller keeps the normal path (the mode, then the person).
  noteWidening(rule: OnAsk, mode: string, log: (line: string) => void): void {
    if (this.widened.has(rule)) return;
    this.widened.add(rule);
    log(`on-ask: a rule accepts ${scopeText(rule.match)} but auto mode «${mode}» does not — ignored`);
  }
}

const scopeText = (match: OnAskMatch): string =>
  match.tool ? `«${match.tool}»` : match.pattern ? `pattern «${match.pattern}»` : 'the ask';

// A rule's scope: the kind it names, the tool's name, and a pattern over that NAME. The
// ask's `text` is never read — a rule scoped to an argument does not exist.
function scoped(match: OnAskMatch, ask: AskView): boolean {
  if (match.kind !== undefined && match.kind !== ask.kind) return false;
  if (match.tool !== undefined && match.tool !== ask.tool) return false;
  if (match.pattern !== undefined) {
    // A pattern the reader accepted is a valid expression; one built by hand that is not
    // valid matches nothing rather than taking an ask down.
    let re: RegExp;
    try { re = new RegExp(match.pattern); } catch { return false; }
    if (ask.tool === undefined || !re.test(ask.tool)) return false;
  }
  return true;
}

// What a `do` may act on: a decline any ask, an accept a y/n, an answer a question.
function acts(doIt: OnAskDo, kind: string): boolean {
  if (doIt === 'decline') return true;
  if (doIt === 'accept') return kind === 'y/n';
  return kind === 'question';
}
