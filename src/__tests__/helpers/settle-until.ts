// The shared wait idiom's one home, with no app attached: `settle` hops and
// `settleUntil` — a wait for a state instead of a number of hops, one that never gives
// up quietly. A harness that must not pull the whole app through helpers/scripted.ts
// (a package's test, a script) delegates HERE; helpers/scripted.ts re-exports these
// names unchanged.
import { flush } from '@flowtty/core/testing';

export const settle = async (n = 10) => { for (let i = 0; i < n; i++) { await flush(); await new Promise((r) => setTimeout(r, 4)); } };

// A wait for a state instead of a number of hops — one that never gives up quietly: a
// condition that never held fails the wait, naming itself in the error. A silent
// give-up reads as success until some later assertion fails on a frame no reader can
// connect to the wait that actually gave up.
//
// The budget is in settles — a fixture polling a drawn frame knows how many hops it
// needs — or in milliseconds (`{ ms }`) for a fixture polling a real process, whose hops
// take as long as they take. `label` names the wait; without one the condition's own
// source is the name. The condition may answer asynchronously (a read that needs a
// verb answered between reads); every poll awaits it.
export type WaitBudget = number | { ms: number };

export const settleUntil = async (ok: () => boolean | Promise<boolean>, budget: WaitBudget = 400, label?: string): Promise<void> => {
  const deadline = typeof budget === 'number' ? null : Date.now() + budget.ms;
  const settles = typeof budget === 'number' ? budget : Number.POSITIVE_INFINITY;
  for (let i = 0; i < settles; i++) {
    if (await ok()) return;
    if (deadline !== null && Date.now() >= deadline) break;
    await settle(1);
  }
  if (await ok()) return;
  const scope = typeof budget === 'number' ? `${budget} settles` : `${budget.ms} ms`;
  throw new Error(`settleUntil: the condition never held in ${scope}: ${label ?? String(ok)}`);
};
