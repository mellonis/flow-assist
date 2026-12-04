// When a queued message reaches the model in a running turn — the one rule the delivery
// (`Conversation.afterTurn`) and the queue line (`queueWaits` on the screen) share.
//
// A message naming an image waits for the turn's end (it goes as a message of its own,
// images and all) and keeps every message behind it waiting too: it was not held by
// choice, and delivering the later text first would reorder what the person wrote. A
// message held with ⇥ waits alone: the person held that one on purpose, and a correction
// typed after it is meant to reach the model now.
//
// Pure and given the image test as a predicate over the message: the brain reads its own
// images map, and a client reads the flag the read side carries, and both draw the same
// boundary.
import type { Queued, QueueWait } from './conversation-types.js';

export function queueWait<M extends Queued>(list: readonly M[], at: number, hasImage: (message: M) => boolean): QueueWait {
  const img = list.slice(0, at + 1).findIndex((m) => hasImage(m));
  if (img === at) return 'image';
  if (img >= 0) return 'behind';
  return list[at]!.hold ? 'end' : 'step';
}
