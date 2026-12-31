// `/scope`: what the person's line means and how the listing reads. Pure text in, text
// out; the chat reads the scope files and sets or clears its pending choice.
import { BUILTIN_SCOPES, type FoundScopes, type FoundScope } from './scope-find.js';
import { resolveScope, type ResolvedScope } from './scope-resolve.js';

const BUILTIN_TEXT: Record<'global' | 'bare', string> = {
  global: 'every tool, skills preloaded, nothing dropped',
  bare: 'no tools, skills none, every prompt part dropped',
};

const sourceText = (s: FoundScope): string => (s.source.kind === 'plugin' ? `plugin ${s.source.plugin}` : s.source.kind);

const descriptionOf = (s: Pick<FoundScope, 'description'>): string => String(s.description ?? '').replace(/\s+/g, ' ').trim();

// What a scope's row says of its skills: the names it preloads under the preload mode, the
// mode alone when it names skills and preloads none, and nothing when it names none.
const skillsSegment = (s: Pick<FoundScope, 'preload' | 'skills'>, scope: ResolvedScope | null): string => {
  const preload = scope ? scope.preload : s.preload;
  if (!preload.length) return '';
  const mode = scope ? scope.skills : s.skills ?? 'preload';
  return mode === 'preload' ? ` · preload: ${preload.join(', ')}` : ` · skills: ${mode}`;
};

// What `/scope` alone lists: the two built-ins, the scopes found in the three places, a
// shadowed one marked, every file with errors as `path:line: message`, and the pending
// choice marked. With `shell.roots` unset it says the project's scopes are not read. An
// offered scope's skills segment comes from its resolution; a shadowed file is not
// resolved, so its own keys speak.
export function scopeListing(found: FoundScopes, pending: string | null = null): string {
  const item = (id: string, description: string, source: string, extra = '', skills = ''): string =>
    `- /scope ${id}${description ? ` — ${description}` : ''} · ${source}${extra}${skills}${pending === id ? ' · pending' : ''}`;
  const blocks: string[] = [];
  const builtins = BUILTIN_SCOPES.map((name) => item(name, BUILTIN_TEXT[name], 'built-in'));
  const resolvedSegment = (s: FoundScope): string => {
    const r = resolveScope(s.id, found);
    return skillsSegment(s, r.ok ? r.scope : null);
  };
  const scopes = found.scopes.map((s) => item(s.id, descriptionOf(s), sourceText(s), '', resolvedSegment(s)));
  const shadowed = found.shadowed.map((s) => item(s.id, descriptionOf(s), sourceText(s), ' (shadowed by the project\'s scope of this name)', skillsSegment(s, null)));
  blocks.push([...builtins, ...scopes, ...shadowed].join('\n'));
  // A pending choice that no longer resolves is named too: the start would refuse it, so
  // the listing must not hide what is still waiting to be used.
  const known = new Set<string>([...BUILTIN_SCOPES, ...found.scopes.map((s) => s.id), ...found.shadowed.map((s) => s.id)]);
  if (pending && !known.has(pending)) blocks.push(`- /scope ${pending} — not found now · pending`);
  if (found.errors.length) blocks.push(found.errors.map((e) => `- ${e.path}:${e.line}: ${e.message}`).join('\n'));
  if (!found.projectRead) blocks.push('the project\'s scopes are not read — shell.roots is not set');
  return blocks.join('\n\n');
}

// What `/scope <arg>` completes: the built-ins, the scopes found now with their source,
// and `none` to clear the pending choice.
export function scopeCompletions(found: FoundScopes, pending: string | null = null): Array<{ value: string; label: string }> {
  const mark = (id: string): string => (pending === id ? 'pending' : '');
  const builtins = BUILTIN_SCOPES.map((name) => ({ value: name, label: [BUILTIN_TEXT[name], 'built-in', mark(name)].filter(Boolean).join(' · ') }));
  const scopes = found.scopes.map((s) => ({
    value: s.id,
    label: [descriptionOf(s), sourceText(s), mark(s.id)].filter(Boolean).join(' · '),
  }));
  return [...builtins, ...scopes, { value: 'none', label: 'clear the pending scope' }];
}

export const scopeSetNote = (name: string): string =>
  `scope: ${name} — the next /subagent start uses it · /scope none clears it`;

export const scopeClearNote = (): string =>
  'scope cleared — the next /subagent start uses the agent file\'s own scope';
