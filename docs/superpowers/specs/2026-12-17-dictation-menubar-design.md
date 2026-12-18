# Dictation — flow-assist tells flow-assist-menubar to transcribe, the text lands in the field

Date: 2026-12-17
Status: design, awaiting approval
Repos: `flow-assist` (host), `flow-assist-menubar` (Swift app), shared: `packages/wire`
Issues: implements the UX of #35 with a local backend; #179 (hosted `/audio/transcriptions`) stays parked.

## Intent and why

Speaking instead of typing, on macOS: a key in the TUI starts recording, the
menubar app captures the microphone and transcribes with a **local** Whisper
model, and the transcript lands **in the chat field at the cursor — never sent
blind**. The person sees and edits the text before sending, exactly as #35
wrote in September.

Why the menubar app owns the microphone: the terminal has no microphone API;
macOS grants mic permission once, to one app, not per terminal emulator plus
per spawned binary; and WhisperKit stays warm in the menubar's memory instead
of cold-starting per utterance. Why local: no dependency on a gateway exposing
an audio endpoint (unverified for the person's gateways), audio never leaves
the machine, and it works offline.

## Goals

- One key in the TUI starts and stops dictation; a visible recording state;
  Esc in recording stops and keeps the take, Esc in the final wait discards.
- **Live partials**: the transcript refines in the field *while* the person
  speaks, and the final pass replaces the last partial on stop — marginal
  decode runs ~4× realtime on Apple Silicon (measured: about 1 s of decode
  per 3–4 s of speech), which pays for the latency.
- The transcript is inserted at the cursor as a paste — editable, never
  auto-sent.
- Transcription runs in flow-assist-menubar with a local model (WhisperKit,
  `large-v3-turbo`).
- The round-trip rides the existing `flow-assist.sock` client protocol; the
  daemon relays between the asking client and the menubar's client, and the
  relay is **client-agnostic** — the TUI is the first client, and
  flow-assist-web (bridge → page) is the second: its Composer triggers the
  same `dictate` op and receives the text the same way.
- Every failure is a readable note: menubar not running, mic denied, model
  not ready, nothing said (too short), the duration cap hit, the connection
  lost mid-recording.

## Non-goals

- The hosted transcription path (#179: `api: "transcription"`, `transcribe`
  role, `POST <baseUrl>/audio/transcriptions`) — parked until a gateway
  actually exposes it; the field earns its place when the feature reads it.
- Voice answering of y/n prompts or questions (the setup doc's §4 routing).
- Continuous dictation, voice output, audio as chat-model input (#35's list).
- Linux or any non-macOS backend: dictation is unavailable there and says so —
  never faked.
- Menubar settings UI for the model choice — builder latitude, keep minimal.

## Anti-goals (what would make this a failure even if it works)

- Text that arrives anywhere but the field (a sent message, an inbox row).
- The microphone hot with no visible sign: both the TUI (`● rec`) and the
  menubar icon (`●`) must show it while recording.
- A transcription that silently replaces or clears what the person had typed.

## Constraints

- A terminal never reports key **release** (verified: flowtty's decoder has
  mouse release events only) — true hold-and-release push-to-talk is not
  expressible. The shape is #35's toggle.
- Space is the field's most-used character and is never taken over.
- One microphone: a `start` while the menubar is already recording — from the
  same client or another — is refused by name ("already recording"), and the
  recording belongs to the client that started it until it stops or cancels.
- The wire only grows within a dialect: new verbs are additive, no dialect
  bump; a wagon-1 client (an older menubar) must keep working — dictation is
  simply absent for it. The page side mirrors the verb in its own wire
  package (`@flow-assist-web/wire`); the bridge learns it too if it
  validates frames rather than relaying blind.
- The wire is the shared contract: zod schemas in `packages/wire`, Swift
  generated via the menubar's `scripts/gen-wire` into `WireGenerated.swift`.
  Both sides change in the same change-set.
- The daemon relays; it never transcribes, never stores audio, and redacts at
  the boundary as it already does.

## Approaches considered

1. **Menubar as the transcription service, daemon relays (chosen).** The TUI
   is already a socket client and the menubar is already a connected client
   that receives live events; the screen broker already establishes the
   "daemon asks a specific client and awaits its answer" precedent. Reuses
   one transport, one permission grant, one warm model. Cost: a new wire verb
   pair and a capability declaration at `hello`.
2. **TUI shells out to a local CLI** (mlx-whisper or whisper.cpp, per #35's
   external-recorder shape). No menubar dependency, cross-platform in
   principle — but per-utterance cold start, mic permission friction on
   macOS (the terminal app plus the binary both need the grant), and a
   recorder-binary hunt on PATH. Rejected: it fights why the person wants
   this — press a key, speak, see text.
3. **Hosted `POST <baseUrl>/audio/transcriptions` (#179).** Needs a gateway
   that exposes the endpoint (unverified), sends audio off the machine, and
   pulls in schema work (`api` field, `transcribe` role) nothing reads yet.
   Rejected for now — parked by its own rule; the TUI's dictation state
   machine below stays backend-shaped so the hosted path can slot in later
   without rework.
4. **TUI connects directly to a menubar-owned socket, no daemon.** Two
   socket authorities, duplicate lifecycle and discovery, and the daemon is
   already the meeting point for clients. Rejected.

## The flow

1. The person triggers dictation from a client that owns a field — the TUI's
   dictation key while the chat field owns the keys (not while a modal, the
   picker, a y/n block, or the `:` line holds them), or the web Composer's
   trigger.
2. Asking client → daemon: a `dictate` request `{ action: "start", language?
   }` — `language` carries the host's `ai.language` when set.
3. Daemon: finds the connected client that declared the dictation capability
   at `hello`. None → the response is the readable note ("flow-assist-menubar
   is not connected") and the asking client shows it — no state change. Found
   → it forwards the request and awaits the answer, the way the screen broker
   does.
4. Menubar: starts recording (WhisperKit's audioProcessor). Accepted (or an
   error: mic denied in macOS's own words, model not ready, already
   recording — whoever holds the mic is named).
5. Asking client: enters the recording state — the TUI draws `● rec 0:07`
   ticking on the status line; the dictation keys are captured; a question
   that arrives keeps waiting (the person is mid-utterance — the same
   courtesy the field's typing gets). As the person speaks, the menubar
   streams **partial** transcripts through the daemon; the asking client
   renders the live partial **in the field as a span that refreshes in
   place** — the partial replaces only its own span, never the text around
   it.
6. The person stops (the dictation key, Enter, or Esc in the TUI — Esc in
   recording stops and keeps, never a discard) → asking client →
   daemon `{ action: "stop" }` → the menubar stops the stream and runs the
   final pass on the last buffer → the daemon relays `{ text }` back → the
   client replaces the span with the **final** text and the span becomes
   ordinary editable text at the cursor. The final is the truth: it may
   differ from the last partial by a word, and the snap to it is visible.
   The final leg is bounded (60 s — the pass re-transcribes the whole buffer
   from scratch, and the bound holds because decode is fast, not because the
   streaming primed it: the whole-buffer final measured 28.5 s on 120 s of
   real speech). Esc in the wait → `{ action: "cancel" }` → the menubar
   discards the samples; the client removes the span.
7. Caps and guards, enforced by the menubar: 2 minutes (auto-stop, transcript
   returned, `capped` noted); under ~0.3 s of speech → the "nothing recorded"
   error. WhisperKit buffers in memory — no temp files anywhere.

## The decided how

- **Key and binding:** one action, `keys.dictate`, default `ctrl+l` — free
  in the host's defaults, the editor, and the exit-key set; verified
  deliverable in Apple Terminal with no setup. It stays rebindable through
  the normal keys config and is drawn with the host's key-cap machinery —
  never a hand-written glyph in a hint. While recording, the same key stops,
  Enter stops and transcribes, Esc stops and keeps; only the final wait's
  Esc discards.
- **Wire (additive, both sides in one change-set):** a new `dictate` op
  (`start`/`stop`/`cancel`, the fields above) with its responses
  (`accepted`, the final `{ text, capped? }`, `{ error }`); between them the
  menubar pushes **partial** events — `{ text }` each, relayed by the daemon
  to the asking client as they arrive. The hello's declared capabilities
  grow a dictation mark following whatever mechanism the screen broker uses
  to recognise its client — per the settled call below, a real registry, not
  a broadcast.
- **Daemon:** a relay in the screen broker's image — find the dictation
  client, forward, await, answer the requesting TUI; a connection that drops
  mid-request fails the pending TUI request with a readable note.
- **TUI (the first asking client):** a small recording state beside the
  field's key handling — it claims keys only after the exit keys and only
  while recording, draws `● rec m:ss` on the status strip, renders the live
  partial as a field span refreshed in place, and on the final replaces the
  span with ordinary text. The insertion path is the one paste path
  (`{ name: 'paste', text }`), so a multi-line transcript cannot send and
  cannot fire a binding.
- **Web (the second, right behind):** the Composer gains the trigger — a mic
  button beside it and a key — and inserts the transcript into the Composer
  as text; the verb is mirrored in `@flow-assist-web/wire`, and the bridge
  changes only if it validates frames rather than relaying blind. The page
  never captures audio: the menubar owns the microphone for every client.
  Its work lands on the web repo's own `dictation-mb`-style branch once the
  host and menubar sides hold.
- **Menubar:** a `DictationService` behind a protocol — WhisperKit kept warm
  after its first use, `large-v3-turbo`, **streaming**: partials as the
  buffer grows (WhisperKit's realtime decoding, or chunked re-transcription
  of the growing buffer as the fallback — both sub-second on this
  hardware), the final pass on stop. Model bundle downloaded on first use
  into the app's Application Support; the icon shows `●` while the mic is
  hot; `NSMicrophoneUsageDescription` in Info.plist. The app is **signed with
  a stable self-signed identity** — the cert is created once, and
  `build-app.sh` gains the codesign step — so the macOS microphone grant
  survives rebuilds instead of evaporating with every unsigned binary.
  Transcription runs off the main thread, and the service answers the wire
  request whatever the outcome.
- **Language:** the request's `language` is passed to WhisperKit when present;
  absent means the model's auto-detect.

## What's left to the builder

- The exact hello/capability mechanism (read how the screen broker recognises
  its client; follow it, don't invent a second one).
- Swift-side tests for the service's state machine with the transcriber
  faked; WhisperKit itself is not exercised in tests.
- Host-side tests with a fake dictation client (the remote-fake-plugin
  precedent): key → start request → accepted → rec state → stop → text as a
  paste, not sent; cancel (the wait's Esc) discards; every failure leaves its note; a wagon-1
  client (no dictation mark) reads as "not connected".
- The menubar's dropdown may surface a "Dictation" row later — not in this
  change.
- Where the model bundle lives and its re-download story are the menubar's
  own; document, don't engineer.

## Settled in the builder check (2026-12-17)

The builder check read the design against the wire, the daemon, and the
menubar. These six were settled as calls; the document above already carries
them.

- **One dictation client, by a new registry.** The screen broker *broadcasts*
  and matches answers — it recognises no client, so it is not the precedent
  for addressing. The daemon grows a per-connection capability registry:
  `hello` may declare the dictation mark; the daemon forwards a dictate
  request to exactly one declaring client — the first connected holds, later
  declarers are noted and stay idle. Two menubar copies can never both
  record.
- **Three visible states, one bound.** Recording (`● rec m:ss`, mic hot,
  the live partial refreshing in the field) → the brief final pass
  (`… transcribing`, mic OFF — the indicator must not say rec) → text in the
  field or a note. The stop leg is bounded at 60 s; past it the note
  replaces the transcript. Esc during the final pass discards.
- **A dropped connection cancels.** The menubar cancels a hot recording the
  moment its daemon link drops (the reconnect ladder makes this rare; a
  one-second hiccup loses one utterance and never leaves a zombie
  recording). The daemon cancels a client's recording when that client
  disconnects. No state reads on reconnect.
- **Language is a new key.** `ai.language` is retired — the host prints its
  retirement note at every start — so dictation reads a new
  `dictate.language` (short codes: `en`, `ru`; absent = the model's
  auto-detect). The retired key's note and semantics stay untouched.
- **The first start with a cold model prepares.** `start` while the model
  bundle is absent answers `preparing` (the download begins, nothing is
  recorded); the client shows `◌ preparing model…`; the key retries. The
  refusal window is only the first minutes after a fresh install.
- **Recording claims the keyboard.** While recording, only the dictate key,
  Enter, and Esc act; every other key is swallowed, so nothing can open a
  panel or the `:` line mid-utterance and type into the stop key.

## Stated properties

- Audio never leaves the machine; no temp files; samples live in memory only.
- The mic-hot state is visible in both apps while recording.
- The menubar owns the microphone for every client; a client never captures
  audio itself.
- A partial is display only: only the **final** text lands in the field as
  editable text, and only the final pass replaces the span. A partial is
  never sent, never kept.
- Every path ends in text in the field, a note in the field's place, or
  nothing — never a silent stop, never a send.
