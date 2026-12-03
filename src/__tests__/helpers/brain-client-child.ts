// A client process of the daemon rig's own (`brain-daemon.rig.test.ts`): it attaches to a
// real `flow-assist serve` socket, sends one message and stays connected until the rig
// kills it. A client's death must leave the daemon's work alone, so the rig kills this
// process mid-turn and reads the daemon's side afterwards.
//
// Nothing of the host's config is read here: the socket, the conversation's name and the
// message come from the environment, and a missing socket is said rather than guessed.
import { SocketBrainClient } from '../../server/client';

const socket = process.env.BRAIN_SOCKET;
const id = process.env.BRAIN_ID ?? 'desk';
const text = process.env.BRAIN_TEXT ?? 'begin';
if (!socket) {
  console.error('BRAIN_SOCKET is required');
  process.exit(1);
}
const client = new SocketBrainClient(socket);
client.events(() => {});
// What a reopened view asks for before it speaks: the conversations the brain runs now.
await client.attach();
await client.send(id, text);
process.stdout.write('sent\n');
// Attached and alive until the rig kills this process: a client that lingered would make
// the pin prove nothing about a death.
await new Promise(() => {});
