// When a queued message reaches the model in a running turn — the one rule the delivery
// (`Conversation.afterTurn`, `beforeRequest`) and the queue line (`queueWaits` on the
// screen) share.
//
// A message naming an image waits for the turn's end (it goes as a message of its own,
// images and all) and keeps every message behind it waiting too: it was not held by
// choice, and delivering the later text first would reorder what the person wrote.
// A queue the person HELD with ⇥ holds every message of theirs in it: the hold is one
// flag over the person's own lines, so a correction typed after the held one waits with
// it — the way to send one line ahead of the rest is the take-back (↑), not the hold.
// A line another agent wrote (`by`) never waits because of the flag: it is not the
// person's own word, and ⇥ does not reach it.
//
// Pure and given the image test as a predicate over the message: the brain reads its own
// images map, and a client reads the flag the read side carries, and both draw the same
// boundary.
import type { Queued, QueueWait } from './conversation-types.js';

export function queueWait<M extends Queued>(list: readonly M[], at: number, hasImage: (message: M) => boolean, held = false): QueueWait {
  const img = list.slice(0, at + 1).findIndex((m) => hasImage(m));
  if (img === at) return 'image';
  if (img >= 0) return 'behind';
  return !list[at]!.by && held ? 'end' : 'step';
}
