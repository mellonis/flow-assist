// The trigger engine: a plugin's structured event names a rule, and the person's own
// `triggers` config binds that rule to the pipelines an event starts. One event runs each
// pipeline bound to the rule once — the captures fill its arguments, a capture no argument
// declares is dropped, a required one missing stops that pipeline alone, and a claim under
// `event:<plugin>:<rule>:<pipeline>:<captures>` keeps a repeated event from starting a
// twin. A run refused before it started releases its claim; a rehearsal reads and writes
// no claim at all.
import type { PluginAgentSource } from './agent-find.js';
import { bindArgs } from './pipeline-args.js';
import { runPipeline, type PipelineCaller, type PipelineDoorEnv } from './pipeline-door.js';
import { findPipelines } from './pipeline-defs.js';
import { forgetDedupe, seenDedupe, sourceKeyOf } from './runs-ledger.js';
import { capturesFor, eventDedupeKey, listTriggers, parseEventPayload, ruleRefusal } from './triggers.js';

// The host the engine runs over: the pipeline door's seam with `cwd` optional — a trigger
// has no project of its own, the binding's project rides the caller — and one `log` line
// sink for a dropped capture and a refused rule.
export interface TriggerRunHost {
  config: Record<string, unknown>;
  cwd?: string | null;
  plugins?: PluginAgentSource[];
  launch: PipelineDoorEnv['launch'];
  activeCount: () => number;
  recordTrust: PipelineDoorEnv['recordTrust'];
  log: (line: string) => void;
}

export interface TriggerOutcome {
  started: string[];
  skipped: Array<{ pipeline: string; reason: string }>;
}

// The prefix a refused rule's log line carries: a host that says a refusal once per plugin
// and rule reads it to tell the refusal from the engine's other lines.
export const TRIGGER_RULE_REFUSED = 'trigger rule refused:';

// The reasons a door refusal leaves the event unspent: the run did not start, so its
// claim — when one exists — is retired and the next observation may start it.
const RELEASES_CLAIM: ReadonlySet<string> = new Set(['cap-reached', 'disabled', 'agent-not-found', 'invalid-args']);

// Fire one event: run each pipeline the person bound to the rule, once per (rule,
// pipeline, captures). The outcome names the pipelines that started and why each of the
// rest did not.
export async function fireTrigger(env: TriggerRunHost, event: { plugin: string; rule: string; payload: unknown }): Promise<TriggerOutcome> {
  const { plugin, rule } = event;
  // A rule is a config path segment: a name with a dot or a slash names no binding and is
  // refused by name, in words the plugin's author reads.
  const refusedRule = ruleRefusal(rule);
  if (refusedRule !== null) {
    env.log(`${TRIGGER_RULE_REFUSED} plugin «${plugin}»: ${refusedRule}`);
    return { started: [], skipped: [{ pipeline: rule, reason: refusedRule }] };
  }
  const parsed = parseEventPayload(event.payload ?? {});
  if (!parsed.ok) {
    env.log(`plugin «${plugin}» raised the event «${rule}» with an unreadable payload: ${parsed.message}`);
    return { started: [], skipped: [{ pipeline: rule, reason: parsed.message }] };
  }
  const { captures, dryRun } = parsed;
  // A binding that is absent, paused or names no pipeline starts nothing: an inert
  // binding waits for a plugin to raise its rule.
  const binding = listTriggers(env.config).find((row) => row.rule === rule);
  if (!binding || binding.paused || binding.pipelines.length === 0) return { started: [], skipped: [] };

  // The definitions read as the door reads them — over the env's own project, never the
  // binding's (the binding's project is the run's, on the caller).
  const found = findPipelines({ config: env.config, cwd: env.cwd ?? null, plugins: env.plugins ?? [] });
  // The ledger's source names the rule as its `key`; the door's caller names it `rule`.
  const sourceKey = sourceKeyOf({ kind: 'event', plugin, key: rule });
  const caller: PipelineCaller = { kind: 'event', plugin, rule, ...(binding.project !== undefined ? { project: binding.project } : {}) };
  const started: string[] = [];
  const skipped: Array<{ pipeline: string; reason: string }> = [];

  for (const name of binding.pipelines) {
    const entry = found.pipelines.find((p) => p.name === name);
    if (!entry || entry.def === undefined) {
      skipped.push({ pipeline: name, reason: entry?.broken ?? `no pipeline named «${name}»` });
      continue;
    }
    const def = entry.def;
    const declared = capturesFor(def, captures, env.log);
    const bound = bindArgs(def.args, declared);
    if (!bound.ok) {
      // A missing required capture (or a value off its type) is an ordinary event for
      // this pipeline: it does not start, and nothing is claimed.
      skipped.push({ pipeline: name, reason: bound.message });
      continue;
    }
    const dedupeKey = eventDedupeKey(plugin, rule, name, bound.values);
    // A rehearsal neither reads nor writes a claim: it is never blocked by a real event's
    // claim, and it never spends one.
    if (!dryRun) {
      const lookup = seenDedupe(sourceKey, dedupeKey);
      if (lookup.unreadable) {
        skipped.push({ pipeline: name, reason: 'the dedupe registry cannot be read' });
        continue;
      }
      if (lookup.seen) {
        skipped.push({ pipeline: name, reason: `already started (session ${lookup.seen.sessionId})` });
        continue;
      }
    }
    const out = await runPipeline(env, caller, name, bound.values, {
      ...(dryRun ? { dryRun: true } : {}),
      dedupeKey,
    });
    if (out.ok) {
      started.push(name);
      continue;
    }
    skipped.push({ pipeline: name, reason: `${out.reason}: ${out.message}` });
    // A refusal before the run started leaves the event unspent. A rehearsal holds no
    // claim of its own, so it never retires the real event's claim.
    if (!dryRun && RELEASES_CLAIM.has(out.reason)) {
      try {
        forgetDedupe(sourceKey, [dedupeKey]);
      } catch (e) {
        env.log(`the claim for pipeline «${name}» under rule «${rule}» could not be released: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return { started, skipped };
}
