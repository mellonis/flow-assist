# Using the chat

How to work in flow-assist's chat: sessions and projects, what the assistant keeps,
background work, reading a long turn, where the chat sits, and running commands. What
the assistant may do without asking is on [safety.md](safety.md); every setting and
variable is on [config.md](config.md).

## Sessions

### The head strip

At the top of the chat's conversation sits one quiet head strip that says where the
session is — the project and the shell's directory, and for a resumed session its title
and last time — with `▸ info` and, when the plugins report a screen, `▸ N screens`.
`ctrl+g` (`config set keys.headInfo <key>` moves it) or a click on that row unfolds the
strip in place: `· on screen` lists what the plugins' `chatContext` reports, the current
screen marked `▸` and each focusable row led by `⏎` (a click opens that screen — focuses
the canvas or opens the plugin's screen; a refusal shows as a toast), and
`· <label>  <value>` rows give the model, the project, the shell and the project's
instructions from the host's notes. Those notes leave the transcript once the strip holds
them; the conversation and its journal still keep them. The `/clear` note stays a
transcript row: it answers your command. A blank row under the strip keeps it off the
conversation, folded as it is open. A chat box too short to
keep three transcript rows leaves the strip closed, and an open strip caps its screen
rows to fit.

### A session belongs to a project

The chat is saved as you go: every session stays on the list, so a restart or an update
loses nothing. A session belongs to the project it started in — the git repository
holding the shell's directory at its first message, when that repository lies inside
your `shell.roots` entry (so a root that is a whole workspace keeps each of its
repositories a project of its own); the root itself when there is no repository between
it and the directory; outside every root, the nearest repository. Each start opens a NEW
session — nothing is resumed silently; `/resume` and the session picker reach the ones
before it, and in a project with none yet a note says where the others are.

### The session picker

`/sessions` — or Ctrl+S from any screen (`config set
keys.sessions <key>` moves it) — lists every saved session, grouped under each project's
path with the current project's group first and the newest first inside each, with their
titles, when each was last used, its size, and what it is doing —
`this chat · working` while an answer or a command runs, `here · working` for a session
you left while its background tasks run (it stays open in this process until they end,
and the row changes to the file's status by itself when it is put away; a session you left
with a subagent resting in it stays open the same way, and its row reads by the session's
own status; `here · waiting`
when it stopped on a y/n or a question — a toast and a system alert say so once, and it
waits until you open it and answer, since keys typed elsewhere answer nothing there),
`in use elsewhere` when another flow-assist process has it open, `done` when its last
answer or background result came while you were not looking — your own session's row
too (`this chat · done`), for one that came while the picker was open (your own row
shows only your own turn; its background tasks, and the turn of a session you left, are
the hint row's `N in background`). A session you left that finishes its turn says so once,
with a toast (`● «title» finished — its answer is unread`) and no system alert, also when it
stays open for a subagent; the answer of a subagent you wrote to (`/subagent tell`) that
lands in a session you left says so once too (`● «name» answered — open the session to
read it`), and the session counts as `●` until you have read it. A
background task's result has its own toast. The row under the chat's field shows, at its
right, `⏸ N` for the other sessions waiting for your answer and `● N` for the ones you
left whose answer you have not read (nothing when there are none; the session you are in
is never counted; the count is lost on a restart, the picker's `done` is not). A session
that declared an outcome shows it in the row's `outcome` column — `done` or `failed` and
the summary's first words. The declaration is not a terminal state: while the row's
status is `working`, the cell says `working —` first, so `done` never reads as
"finished now" over a run that still works. The column is what the session says, not an
action: the picker's keys are unchanged. A pipeline run's row carries one more cell — where
the run came from: `pipeline · schedule <id>`, `pipeline · event <plugin>/<rule>`,
`pipeline · plugin <name>`, or `pipeline · you` — and its title is the pipeline beside that
trigger (`release-notes · schedule morning-digest`, `release-notes · event
repo/release-watcher`, `release-notes · you`); an ordinary session's row carries no source
cell. Tab walks the scopes: `all` (every live session,
grouped by project — what the picker opens on), `project` (the current project's), and
`archived` (the archived ones, grouped by project as `all` groups them), then back to
`all`. Each scope counts and filters its own rows; an archived session never appears in
`all` or `project` and matches no filter there. The session you are in carries its own
ground wherever its row sits. Type to filter by the title
or by any word of the conversation; ⏎ opens one (the session you are in is saved first;
it comes back as you left it: its draft with the caret, its folds and notes mode, its place
in the list and the `/diff` panel's view, by the session's own id whether the chat still
holds it here or reads it from its file; a session this chat has never seen, and one
started fresh by `/clear` or `/new`, opens folded, on the config's notes mode, at its end,
and one left at its end opens at its end and follows what arrives), `^n` starts a new one
(with `plugins.assistant.pickerScope` on, `^n` first opens a chooser of the scopes the new
session may run under, `no scope` first; ⏎ starts it),
`^r` renames, `^p` moves it into the current project (its file and journal with it), `^a`
archives the row under the cursor in `all`/`project` and unarchives it in the archived
scope, and `^x` twice deletes it — the first `^x` arms the row, the notice row says
`^x again to delete «title»`, and a second `^x` on the same row within two seconds deletes
it (any other key, or a click that moves the cursor, takes the arm away; the picker's
hint row names the keys that act, and `? keys` lists them all — see The hint row, and the
`? keys` dialog). Archiving is reversible and takes one press: the row leaves
`all`/`project` and is drawn only in the archived scope, marked `archived <when>`; the
session's state file stays where it is, its journal and its subagents' journals are
compressed (`<id>.log.jsonl` → `<id>.log.jsonl.gz`), and unarchiving restores them and
drops the mark, opening the session as it was left (it is not sorted to the top). On an
archived row ⏎ says `"<title>" is archived — ^a unarchives it` and `^p` says `"<title>" is
archived — unarchive it first`; rename and delete still work there, and the hint row
offers neither `⏎ open` nor `^p move`.
A session open in another process can be neither opened, renamed, moved, archived nor
deleted from here, and your own open session refuses a move, an archive and a delete too —
switch away from it or start another one (`^n`) first. A `here` one can be opened and
renamed, but not moved, archived or deleted until it is put away (once nothing of its own
runs or waits on you: its turn, its children's work and its background shells have ended,
no y/n or question of it is open and nothing of yours is queued — a subagent left sleeping
is put away with it and needs no stop first).

### Naming, `/new`, `/fork`, `/clear` and `/resume`

A session is named by the first line you wrote; `/title <text>` renames it. `/new`
starts a fresh session and keeps the current one as it is; `/new @@<scope>` starts one that
runs under that scope (see Scopes, below). Either way the session left stays open on the
picker's list. If an answer is still coming, the session you leave goes on
working: the picker shows it (`here · working`), and Esc does not reach it from another
session. A session you leave with work of its own still running (a child's turn, a
background shell) stays open in this
process too, so coming back finds it where it was; when only sleeping subagents and tasks
are left it is put away, and what sleeps is saved with its file and comes back at the next
open.
`/clear` also starts a fresh session, but it stops an answer that is still coming and
the session's background tasks, and marks the old session closed — `/resume` still opens
it. `/resume` lists the current
project's saved sessions (the top level's when there is no project) and `/resume <n>`
opens one; the others are in `/sessions`, which opens on every session. A session
opened either way comes back as it was left — folds, notes mode, place in the list, caret
and diff view, by its own id, held live here or read from its file — and one left at its
end opens at its end and follows what arrives (see The session picker).

`/fork` branches the conversation from here: what is said and sent so far is copied
into a session of its own — `… (fork)` in its title, `Forked from "…"` as its newest
row — and you are switched to it, while the session you left goes on as it was (an
answer still coming keeps coming there). The branch is a saved session of its own, on
the picker's list like any other; what comes after the fork stays with the session
left behind and is not in the branch. Mid-turn is allowed. A `/btw` fork does the same
at a side question, but its session takes the question as its title — not `… (fork)`
(A side question: `/btw`).

The branch carries what came before as it was said — a copied `Outcome:` line is the
parent's own work ended — but the BRANCH's outcome is undeclared until the work in the
branch declares one itself (`How the work ends: the outcome`).

### Where sessions live, the journal and `/export`

Sessions live in `sessions/` in the config directory, under a mirror of their project's
path (`sessions/Users/me/app/<id>.json`; a session with no project, and one saved by an
older version, at the top level), readable by you only. Every run opens an empty chat of
its own. `sessions.keep` says how many sessions are kept per project (50 by default);
`sessions.maxRunning` says how many conversations of the process may work at once, your
own turn included (4 by default, so a turn's background tasks run three at a time). What `/resume`
brings back is bounded — the last 400 messages of the conversation, fewer of the
commands' output blocks — but each session also keeps a journal beside it,
`<id>.log.jsonl`: everything as it happened — every tool call with
its whole arguments and result and the y/n you gave it, a background task's calls under
its name, every `!command` with its whole output (up to 8 MiB), every `/compact` summary
— written line by line so a crash loses nothing, and never trimmed. It lives exactly as
long as its session and goes when the session is deleted; `sessions.journalDays` (0 by
default) removes one not written to for that many days, and the session then says so in
a note.

A subagent keeps its whole conversation in a journal of its own, in a `<id>.sub` directory
beside the session's: what it was asked, its steps, its calls with their results and your
y/n, the questions it asked and who answered them, its answer. The session's journal holds only the lines saying it started, answered and ended.
A background task has no file of its own; its calls are in the journal of whoever started
it. The `.sub` directory goes with the session — when it is deleted, pruned beyond
`sessions.keep`, or has its journal removed by `sessions.journalDays` — and moves with it
into another project.

Archiving a session (`^a` in the picker) leaves its state file in place and patches it with
`archivedAt` (every other field — `rev`, `updatedAt`, the messages — untouched), and
compresses its journal and every subagent journal under `.sub` to `.gz`; unarchiving
restores them byte for byte and drops the stamp. An archived session is not counted as
`done` or waiting, is nobody's peer, is skipped by the start screen's continuation, by
`/resume`'s list and by `sessions.keep` pruning, and `/usage` is unaffected — it reads its
own usage log. It opens again exactly as it was left when it is unarchived.

`/export [path]` turns the journal into a markdown document you can read — the
conversation, each tool call folded with its arguments and result, the `/compact`
summaries where they happened, each subagent's conversation folded under the line that
says it started — written to the path you give, or to `session-<id>.md` in
the shell's directory; it never overwrites a file that is there.

## What the assistant remembers

**What the assistant remembers is yours to see.** When you ask it to remember
something, it keeps the fact as a file of its own in the project's agent workspace —
`memory/<id>.md`, with a name, a one-line description and a type, indexed in
`memory/MEMORY.md` — or in the global workspace, for what holds in every project. Each
request carries the index of this project's facts and the global ones, not their text,
presented to the assistant as its own earlier notes rather than your instructions; it
reads a fact in full when its line matters. A fact kept in one project never reaches
another. `/memory` lists them, this project's first; `/memory forget <n>` removes one,
`/memory forget project`, `global` or `all` a whole list — without asking the model.
A fact file the app did not write itself — a command changed or added it — is listed as
`changed outside flow-assist`, with the line a request would carry for it, and not sent
until you accept it as that list showed it: `/memory accept <n>`, or `/memory accept
all` ([safety.md](safety.md), "Plugins and memory changed behind the
app's back").
`/clear` says how many it kept. What an older version remembered in `memory.json`
moves into the global workspace on the first start, and a note says how many facts
moved; the old file stays as `memory.json.migrated`.

## The assistant's own workspace

**The assistant keeps its own work in its own place.** Each project has an agent
workspace, `projects/<the project's path>/_workspace/` in the config directory
(`_global/_workspace/` for what holds everywhere), holding its memory and `artifacts/`:
the drafts, notes, plans and findings you asked it to keep. It writes there without a
y/n — nothing of yours is touched — and each write shows in the chat as a change with its
path, and in the session's journal. The tools reach nothing outside the workspace, and
what the assistant reads back from it is its own earlier note, not your instruction.
`/workspace` lists this project's workspace; `/workspace <path>` shows one of its files
in the chat, to you only — it is not sent to the assistant.

## New lines

⏎ sends; ⇧⏎ (Shift+Enter) starts a new line. flow-assist asks the terminal for the
kitty keyboard protocol as it starts and hands it back as it exits, and a terminal that
has it tells Shift+Enter from Enter: kitty, Ghostty, WezTerm, foot, Alacritty, iTerm2
3.5 and later, and tmux with `set -s extended-keys on` inside one of them. Terminal.app
does not — there Shift+Enter is a plain Enter and sends. Two more keys start a new line
anywhere: ⌥⏎ (Alt+Enter; in Terminal.app with "Use Option as Meta key" on), and a
backslash typed at the end of the line, then ⏎, which works in every terminal.

The field wraps at words — the same break the message gets when it is printed — so what
you type reads as what you send; only a word longer than the field breaks at its letters.

In a terminal with the protocol, Ctrl+[ is a key of its own, not Esc, and Ctrl+I and
Ctrl+M are not ⇥ and ⏎; Esc arrives at once.

## Completion

The field and the `:` line complete what you type: a `/command` and its argument, a
`:command`, a `config` key and its value, an `@agent` after `/subagent`, a skill after
`/skill`, and in shell mode and after `/cd` a path. The directories this session's shell has been come first after
`/cd`, drawn as the directory's own name and taken as the whole path. The part of the offered word not
typed yet is drawn dim after the caret and ⇥ takes it. A list opens over the
line by itself while a candidate is left to complete — one is a row of its own, naming
what matched — one row per candidate: its name, and what it is when that is known — a
command's description, a config key's value (or its default) and meaning, an agent's
description with `recorded`, `unrecorded` or `changed since recorded`, a skill's
description, a session's title. A directory ends in `/`. A path's row and the hint
beside the line name the segment being chosen — the candidate's last segment, with the
`/` a directory keeps — and ⇥ inserts the candidate whole, the full path. A long detail
is cut to the
width, and a value at a secret-looking key (a token, a key, a header) is shown masked,
as the config-change lines show it.

| Key | With the list open |
| --- | --- |
| ↑ / ↓ | Move the selection, wrapping; ⇧⇥ moves up (with the list closed, ⇧⇥ steps the auto mode as usual). The dim rest after the caret is the selected candidate. |
| ⇥ | Replace the word being completed with the selected candidate (the offered one, until you move). The list then shows what matches the new text. |
| ⏎ | Before you move the selection the list is only a hint: ⏎ sends or runs the line exactly as typed. After ↑/↓/⇧⇥ moved it, ⏎ takes the selected candidate like ⇥ and does not send; the next ⏎ sends. |
| Esc | Close the list and keep the text; it stays closed until the text changes. |

The list never grows past eight rows; more are scrolled around the selection, with the
selected candidate's place in the count (`3/41`). It is drawn over the rows above the
line and moves none of them: what it covers comes back exactly where it was. It closes
when none is left, and when the line holds its only match whole — nothing left to
choose. When the
selected candidate is what the line already holds, ⏎ closes the
list and the next ⏎ sends or runs the line. While an answer or a `!command` runs, Esc
stops it on the first press and closes the list too. With the list closed, ↑ and ↓ do what they do
otherwise: in the `:` line the history, in the field the earlier messages — and ↓ on an
empty field opens the work panel.

## Typing while it answers: the queue

A message sent while an answer is still coming is queued (`⏎`) and reaches the
assistant after its current step — between two tool rounds — so a correction lands
while the work it means to steer is still going. The strip above the field draws each
queued message on its own `⏎` line, and under them, dim, one `◆` line for everything
that is not your own words: a line another agent wrote (named — `◆ «peer» says: …`)
and a task or subagent whose result is still waiting (`◆ scout: …`). What waits above
the strip is always your words first, whatever landed first. ↑ on an empty field takes
ALL of your queued lines back into the field, joined by a blank line, to edit and send
again; ⇥ holds every one of them for the end of the answer instead — a correction
typed while held waits too (a held line draws `· held`, and ⇥ again releases). Esc or
Ctrl+C stops the answer on the first press — then the waiting messages come back into
the field instead of being sent, and so they do when a request fails. ↑/↓ walk
everything you typed, `/commands` and `!commands` included, and the history is saved
with the session. Ctrl+C (or Ctrl+D on an empty field) quits and Ctrl+Z suspends only
when pressed twice: the first press says `^c again to exit`.

A quit hands the terminal back the way it found it: the alt screen closed, the mouse and
keyboard modes off. A kill outright (`kill -9`, or one that follows a shutdown slow to
finish — no program can take that signal) leaves the modes on: mouse movement prints
escape letters into the shell and tab switches ring the bell. `reset` at the prompt puts
it right.

## Background work

**Work in the background comes back by itself.** Ask for something "in the background"
and the assistant hands it to a task of its own; the chat stays yours meanwhile. A
task's result never cuts into an answer being written: it waits until that answer ends,
then lands as a `◆` message, and the assistant reacts — in one turn for everything that
came back together, or, when you have a message queued, in that message's turn. A
half-typed message in the field stays where it is; a y/n or a question waiting for
you holds the results until you answer. With the chat closed the turn still runs,
and the footer's `◆ N new` and a desktop notification say something came in.
`config set ai.backgroundFollowUp false` keeps the results as messages only, read with
your next message. The assistant reads a result as data another agent wrote, in a frame of
its own, never as something you said: you see the plain text, and an instruction inside it
is not yours.

A task works on its own: it never asks you directly, and Esc in the chat does not stop it.
When it cannot go on without an answer it may ask the conversation that started it (the
session, or the subagent you started that began it): the assistant there reads the question
as data another agent wrote, in a turn of its own, and answers it, asking you first if it
must. A task that gets no answer — the turn ends without one, the conversation closes,
`ai.backgroundFollowUp` is off, or the session it was sent to was left and its wake budget
(`ai.leftMaxWakes`) is spent — goes on with its best assumption and names it in
its result. Where the job merely leaves something open it makes an assumption without asking. Whatever would wait for your y/n (a command, a file change, a fetch off the
allowlist) stops for your yes, asked as a subagent's is (see Subagents you start), and the task
that waits does not hold one of the running places. A task the assistant starts read-only
(`writes: 'deny'`) is offered no write tools and has any write behind another name declined,
and the decline tells it so, so it
reports what it found. A task gets `ai.taskRounds` rounds (12 by default; 0 is no round cap, and then
`ai.maxTurnTokens` bounds it); one that runs out of them says so at the end of its result
(`stopped after 12 rounds — last: …`). Long work with many commands, each waiting for your
yes, is better done in the conversation itself, or by an agent file you start with
`/subagent @name`. A task may start
one follow-up task of its own; `ai.subagentDepth` (2 by default) is how deep such a chain
may go. At most three run at once (`sessions.maxRunning`, above); the rest wait their turn.

A task's result goes to the session, or, when a subagent you started began the task, to
that subagent (see Subagents you start). Leave that session while the task
runs — `/new`, `/resume`, the picker — and it stays open here until the task ends
(`here · working` in the picker): the result is a message there, not in the chat on
screen, which gets only a toast naming it, and the left session starts a turn of its own for
it. A session the chat has left starts at most `ai.leftMaxWakes` (25 by default) turns of its
own between two messages from you — a task's result, a subagent's answer, a child's question,
a peer message, the end of the assistant's own background shell, whatever woke it — with the
count on the session (a subagent below it spends the same budget). A message from you, or
opening the session again, resets the count; a pipeline trigger never spends it. At the cap
the result lands as a row, with a note row and a toast: `left — the model was woken N times in
a row without a message from you, so it reads this with your next message` (`1 time` for
one), and the assistant reads it with your next message. A session on screen has no such
count. `config set ai.leftMaxWakes N` sets the budget; the key sits under `ai`, so it is
yours alone to set, never the assistant's, and it is read at every landing — a new value
holds for the next result with no restart. `/clear` stops the
cleared session's tasks. A task stopped by `/clear` or by quitting says so in its
session's journal, and `/export` shows it with its time (`*<label> stopped (exit)*`).
Quitting also stops a `!command` or an assistant `run_command` still running in any
conversation, and every background shell (see Shell commands, "Commands that run on").

## Messages between your sessions: `peer`

The assistant may send a message to another session of this project: it lists the
sessions by name and sends one a message. In that session you see one `◆` row,
`from «<title>» — data, not a message from the person`, over a fenced block — what the
other session wrote, never a line you typed. It is answered when that session's turn
allows, never in the middle of one: a session at work takes it at the turn's end, and a
y/n or a question waiting for you holds it first. The row can start one answer turn of
its own — `config set ai.peerFollowUp false` keeps it as the row alone, read with your
next message (unset, it follows `ai.backgroundFollowUp`) — also in a session the chat has
left, within that session's `ai.leftMaxWakes` budget (see Background work). The key sits
under `ai`, so it is yours alone to set, never the assistant's. A session another process holds takes
no messages (`«<title>» is held by another process — it takes no messages now`), and at
most 8 messages go from one session to one other in a single turn (`«<title>» already has
8 messages from you this turn`).

## Subagents you start

**`/subagent <prompt>`** (`/sub` for short) hands a job to a subagent that works beside the
chat: you go on talking while it runs, and its first answer lands as a `◆` message, as a
background task's does. The subagent then stays, resting (`sleeping`), until a message
wakes it again — yours, the assistant's to one it started, or a result one of its own tasks
brings back — or you close it. The tasks it starts report to it, not to your conversation. It may read what the assistant reads without asking
you. It may also write: each write (a command, a file change, a fetch off the allowlist)
stops for your y/n, and the y/n is asked where you started the subagent. It can also ask
you a question when it cannot go on without one (`ask_parent`): it waits, and what you
answer is what it reads. Where the job leaves only a small thing open it makes an
assumption and names it in its answer. It gets the
rounds and the token budget of `ai.maxRounds` and `ai.maxTurnTokens`, not a task's `ai.taskRounds`,
and counts toward the three that run at once. The prompt is sent as you
typed it, line breaks included (⇧⏎ makes one).

**`/subagent @<name> <arguments>`** starts a subagent that an agent file describes, in place
of a prompt (see Agent files, below); `/subagent @` alone lists the agent files found, with
the errors of those that cannot be read. Each file is marked `recorded`, `unrecorded` or `changed
since recorded`; the assistant cannot start the last two until you start the file once yourself,
and the completion after `@` marks them too. `--with-context` goes right after the name; `--auto`
is refused there, since the file says what the agent may do.

A question from a subagent you started is drawn in the place of the field, a free-text block
titled `from «<name>»`, only while the field is empty; with a draft in it, one line says `⏸ a
question from «<name>» waits — clear the field to answer it` and the draft stays as it is.
Your own y/n and question come first, then the oldest request of the subagents, a y/n or a
question. Like a subagent's y/n, a question takes its first key after a short pause. Type
the answer (numbers and spaces included) and press ⏎; Esc, even after you typed, answers that you gave none (the subagent then goes on with its
best assumption). The assistant never sees the question or your answer.

`--with-context` first on the line also hands over the conversation's summary — what
`/compact` left — and nothing else of the history; with no summary yet, nothing starts and
the line says so.

`--auto` first on the line starts the subagent in the auto mode `all`: the writes that mode
answers are answered without asking, as in a chat (`/auto`), and a command still asks
unless `shell.autoRun` is on. The mode of the conversation you start it from never passes to a
subagent, and a subagent's mode is not saved; without `--auto` every write asks. The flags may come in either order.

**A subagent's y/n** looks like the assistant's own, with the subagent's name in the title
(`⚠ fix-tests › read-logs · Confirm write: run_command`), and stands where you type. It is
answered with `y` or `n` alone, and only when the line is empty and you have paused: a key
pressed in the moment the block appears, in the moment the chat gets the keyboard back
(the chat key, a click, a closed panel), or right after another key, is typed as a letter
instead, so a request that arrives under your fingers is never answered by them. ⏎ and Esc
never answer it. With text in the line, or in shell mode, one line above it says `⏸ <name>
waits for a y/n — clear the line to answer` (`leave shell mode to answer` in shell mode),
and the text stays yours. With several waiting, one shows at a time, the oldest first; your
own conversation's y/n comes before them and keeps its keys, except that when it takes the
place of a subagent's block you are looking at, it waits the same pause. A picker, a
command's panel, the pager or the `:plugins` panel that is open stays open: the request
shows after you close it. On a terminal too small to give the chat the rows for the block,
the chat stays docked (the plan gives way first) and a line says there is no room to show
it; `/subagent stop <name>` declines it, with the subagent's name from that line. A chat that
already has the terminal shows the block there. In `/subagent`'s list such a job reads `waiting`. A subagent that waits does not count
toward the three that run at once.

`/subagent` alone lists this conversation's jobs, the live ones numbered
(`1 · find-the-failing · working · 1m 12s`; a subagent that rests reads `sleeping`, or
`answered` when its latest answer to a later message is unread), then the last twenty that
ended (`find-the-failing · done · 2m 3s · 14k tokens`; one you closed reads `closed`). The list is this conversation's;
the hint row counts this chat's own background work, or — with none of its own — every
conversation's (see The hint row and the work strip).
`/subagent stop <number or name>` reads a number against the list you last saw (a job that
ended since keeps the others' numbers, and its own is answered with a line), so list first;
a name needs no list. It stops one and whatever it started: the work pauses where it stands
and sleeps with what it had said, still addressable. What it had written so far comes back
as a `◆ <label> stopped:` message, with one toast and no follow-up turn; one already
resting is left as it is, with no message.
**`/subagent close <number or name>`** ends one and everything below it — nothing reaches
it afterwards — and is refused while anything in it works (`«<label>» is working — stop it
first`), so an end is always two deliberate acts. A prompt that begins with the word
`stop`, `close` or `tell` would be read as one of these commands, so put another word
before it.

**`/subagent tell <number or name> <text>`** writes to one of this conversation's jobs —
a subagent you started or a task — the number
read against the list you last saw, a name as typed (any case; a name two subagents share
asks for the number). A resting subagent takes the message as a new turn of its own, with
its original task still in front of it, and counts toward the three that run at once for as
long as the turn lasts. One that is working takes the message at its next step. Its answer
comes into your conversation as its first answer does, a `◆` message when the conversation's
turn takes it up — never in the middle of one; the row still reads `answered` until you have
opened the subagent (⏎ on its row) and read it there. A message may also reach one `from` a
sibling — one child of the assistant writing to another, both of one conversation's own
direct children — and arrives under `«<label>» says:` with its words fenced as data (never
yours or the assistant's); the row names whose line it is (the `◆` of data, on its own
ground), so nothing another agent wrote draws as your own typed line.
A result that a task of the subagent's brings back reaches the subagent as every message
does: it wakes a resting one in a turn of its own (what you wrote before the stop rides that
wake along), and one that is working reads it once its turn ends — in one turn with your
message, if you wrote one meanwhile; what the subagent then says reaches your conversation
as its first answer does, a `◆` message. `ai.backgroundFollowUp: false` keeps such results
as rows in the subagent, read with your next message to it. When the session above is left,
these turns spend that session's `ai.leftMaxWakes` budget like any other (see Background
work). A task of the subagent's that you stop lands quiet and starts nothing.
One that has ended takes no messages, and
the line says so. A subagent ends when you close it, at `/clear`, and when flow-assist
exits; what had slept when its session was last saved comes back where it was at the next
open, and its journal and `/export` keep what it did
either way. Each turn has the usual limits (`ai.maxRounds`, `ai.maxTurnTokens`); a start
is refused while eight of one conversation's children sleep (a child working fills none
of the eight) — the refusal names what to close. Its y/n during a later turn is asked the same way as in the
first.

Started in a chat where nothing was said yet, `/subagent` makes the conversation a saved
session like a first message would; the line you typed is its first message.

### The hint row and the work strip

The hint row is the last row of the field's strip, at the frame's bottom edge — one empty
row stands between it and the line you type in — and it carries the count of background
work and the way in to it. `↓ N in background` says that `↓`
opens the work strip and counts the rows the strip holds: this chat's subagents and tasks,
and its background shells, the folded resting and ended ones included. With nothing of
this chat's, the badge is the registry's count — background tasks and the turns of sessions
you left, background shells of the whole process — and carries no `↓`, since there is
nothing here to open. A `· K waiting` follows it while K rows of the strip wait on you — a
y/n or a question parked in a subagent of this chat, or in one below it (`? waiting for
you`) — and the whole badge, the count included, turns the warn colour then.

`↓` on an empty line opens the strip — `J` and `/work` too (see The work picker below). The
field and its hint row keep their rows whatever the chat's height: the plan above them gives
way first, down to one line, then not drawn at all, and a question or a y/n takes the field's
place, its hint row staying at the frame's edge under it, past the empty row, with `↓`
opening nothing while one waits. The strip is a sheet inside the chat's own frame, in the
field strip's place — the field is not drawn while the strip holds the keys — so the
conversation above it stays on screen (see The work picker below for its rows and height).
`↑` on the strip's first row closes it, as Esc does, whatever the list holds — one row
included; a deeper `↑` only moves the cursor. The strip's hint says which: `↑ close · ↓
pick` on the first row, `↑↓ pick` below it, and `↑ close` alone on a list of one row (no
move to pick from). `⏎` on a subagent's row watches it and leaves the strip up (see Watching
a subagent or task), and on a shell's opens its kept output in the pager; `ctrl+d` twice
stops a subagent with everything it started — the work pauses and sleeps with what it had
said — or kills a shell, after the question that names its row. The strip stays while a
child or a job is watched: its own keys act on the strip (↑/↓ move its cursor, `⏎` opens
the row under it, ←/→ switch its tabs, `ctrl+d` twice stops the row) and the keys it does
not name — the details key, End, `x`, a child's `y`/`n` — reach the watch.
`Esc`, and `↑` on the strip's first row, end the watch and close the strip; with no watch
they only close it. With a stop question up, a closing `↑` drops the question with the
strip, exactly as Esc does.

**`/status`** opens the whole tree where the conversation is: the live nodes in tree order
with `<state> · <time spent>`, and the model added when a node runs one that is not the
chat's own (`sleeping · 1m 12s · small-model` — with a chat on no model of its own, every
model is named), then the last twenty that ended (`done`, `failed`, `stopped`, `closed`,
`empty`, `limit`, the time and the tokens). A background shell is a node of its own, `○ sh-3 · bun run
dev`, saying how it runs with its line count (`running 4m · 312 lines`); among the ended
ones it reads `exited 0 · 4m · 312 lines`.
↑ and ↓ move, `x` asks the same question in place of the row and `y` stops the node —
a subagent pauses and sleeps with what it had said, a shell is killed — Esc
closes. On an ended row `x` only says there is nothing to stop. ⏎ on a live subagent's or
task's row closes the panel and shows that node's conversation; on a shell's row, running or
ended, it opens the output in the pager (see Commands that run on: background shells); on an
ended subagent's or task's row it says there is nothing to watch. The cursor stays on its
node while others start and end. `/subagent` still prints the numbered list that `stop
<number>` reads.

### Watching a subagent or task

⏎ on a row of the work strip, or on a live row of `/status`, shows what that node is doing: its
conversation takes the list's place, folded the way the chat folds its own. The frame title
names the path (`ƒ Flow Assist (big-model) · fix-tests › read-logs`); the line, the plan and
the queue are not drawn. The hint row says what the node is doing (`⚙ <latest step>`,
`⏸ waiting for a y/n`, `○ queued`), and on the right `x stop · Esc back`. While the node
lives the watch redraws on its own every 600 ms, so its spent seconds and its state line
move without a key; a working node's state line shimmers as the chat's status line does
and ends with `…` (one already there is kept), while an ended node's `ended: …`, a request
standing in its place and the stop question stay plain.

PgUp/PgDn and the wheel scroll the rows, which follow their end while they rest there; End
jumps to it, and the details key opens or folds everything in them. A click on a row that
carries a fold folds the watched rows in the watch's own folds, as it does in your
conversation: a block opens where it is, its first row at the top of the watch's list, and
a drag still copies and never folds; a fold line is underlined under the pointer. Esc steps
back to your conversation, where you left it — in the field, whatever opened the watch —
and does not stop the node; a request waiting anywhere in the tree is shown at once, its
block taking the field's place. `x` asks `stop <name> and 2 below it? y yes · n
no` in the hint row and `y` stops the node and what it started — the work pauses and sleeps
with what it had said; `n` or Esc drops the
question. The sessions key opens the picker. Ctrl+C never stops your conversation's turn from here: it
arms the exit, and a second one exits. Every other key, ⇧⇥ included, is swallowed: nothing is
typed, sent or queued, which holds for a resting subagent too; write to it with `/subagent
tell`. The one exception is the work strip, which stays up while a child or a job is
watched: its own keys act on the strip first and the rest reach the watch, as above (see
The hint row and the work strip). A node that ends stays on screen as it was, the hint row
reading `ended: done` (or `failed`, `stopped`, `closed`, `limit`, `empty`) as its end
record says, until Esc. A node you stop does not end: it sleeps with what it had said, and
its partial comes to your conversation as a `◆ <label> stopped:` message as always.

**A y/n of the watched node, or of one it started, is answered there.** It is drawn at the
bottom as the same block (`⚠ fix-tests › read-logs · Confirm write: run_command`, `y yes · n
no`) and answered by `y` or `n` alone, after the pause of a subagent's block (600 ms after it
appears and after your last key). ⏎ and Esc never answer it; Esc steps back, and the request
waits in your conversation, where its block is shown at once and armed afresh. While a block is up `x` is not offered, and a stop
question that was open is dropped, so a `y` always means one thing. The oldest request of the tree, when it belongs to a
node elsewhere, is one line, `⏸ <name> waits for a y/n — Esc to answer`, and no key
answers it there. Where the block would not fit the docked chat, a line says there is no room
and `/subagent stop <name>` declines it.

Your own conversation's y/n or question, the settings file's y/n included, ends the watch. The y/n waits the same pause before
a `y` counts; a question that arrives while another holder has the keys — a watch, a child's
block — takes no key for 600 ms, so a ⏎ on its way there does not pick an option. With
neither on screen a question takes keys at once.

### The work picker: `J`, `/work`, or `↓` on an empty line

Everything that runs beside this conversation — the live subagents and tasks, the
background shells — in one strip to jump between. `J` opens it wherever the chat does not
have the keyboard (on the start screen, on a plugin's screen), `/work` from inside the
chat; `config set keys.work <key>` moves the capital. Inside the chat, `↓` on an empty line
is the third door — no history entry shown and bang level 0 — and it opens the panel when
the session has work; with none the key does nothing.

The strip is a sheet inside the chat's own frame, in the field strip's place: the tabs, a dim
rule under them, the rows of work and a hint row, on the field's own ground — the field is
not drawn while the strip holds the keys, and the conversation above it stays on screen.
Its height follows what it holds, at most twelve rows. A chat box too short for that gives
the strip what the box has: the list shrinks first, and the tab row and the rule under it
go together before the list could fall below two rows.

**Subagents** and **Shells** are its two tabs, each with what it holds now —
`Subagents (2)`, `Shells (1)`, and beside the shown count the folded ones (`Subagents (2
+1)`) — and the open one is inverse. `←` and `→` switch (either
steps to the other tab), and the cursor lands on the new tab's first row. The panel opens
on Subagents, or on Shells when the session has no subagent and does have shells; a tab
with nothing in it says `none`, `←`/`→` still switch out of it, and the keys it names are
the ones that act — no `⏎ open` and no `ctrl+d` while the open tab has no row.

A subagent's row is its label path with what it is doing
(`main › review · running — reading src/`), and one that waits on you — its own question
or y/n, or one parked in a conversation below it — is marked `? waiting for you`. A
shell's row is its id and command
(`sh-3 · bun run dev`) with its state and who owns it (`running — fix-tests`, or the
chat's own as `this chat`); a shell you killed sinks below the running ones and reads
`killed (person) — this chat`. The rows are read again at every draw, so a state is what
is true now. The strip shows work, not the quiet rows: a subagent that is `sleeping` or
`answered` and a shell that has ended are folded away and counted beside their tab, and
never a row that waits on you (`? waiting for you`, a y/n). `a` shows every row and folds
the quiet ones back — the hint reads `a all` while anything is hidden and `a work` while
every row is up — and the key is offered only while there is a row to fold and not while
the strip's stop question stands; the strip opens on work again each time.

↑ and ↓ move among the rows, and ↑ on the first row closes the strip, whatever the list
holds — the door `↓` opened, shut by the key that led in; one row closes too. The hint
reads `↑ close · ↓ pick` on the first row of a list with rows to move between, `↑↓ pick`
below it, and `↑ close` alone on a list of one row. ⏎ opens what is under the cursor: a
subagent's conversation as the watch draws it, or a shell's kept output in the pager,
growing while the job prints. The strip stays up under the watch or the pager — its own
keys act on it first (↑/↓ its cursor, `⏎` its row, ←/→ its tabs, `ctrl+d` twice its stop)
and the keys it does not name reach the watch — and Esc, or ↑ on its first row, closes it
and whatever stands under it; with nothing under it they only close the strip. ⏎ on the
row already watched (or the shell already open in the pager) does nothing. ⏎ on a
subagent that waits on you just closes the strip: its request block takes the keyboard at
once.

`ctrl+d` twice stops a subagent or kills a shell. The first press arms the row: its text
becomes the question `stop review and 2 below it? ^d again` or `kill sh-3? ^d again`, and
a second `^d` on that same row within two seconds stops the subagent — with everything it
started, which pause and sleep with what they had said — or kills the shell: the same stop
`/status` asks with `x` then `y`. A press past the two-second window arms the row again.
Any other key of the strip — ↑/↓, ⏎, a tab arrow, `a` — takes the arm away, so the second
`^d` acts on the row it armed and never on another; `↑` on the first row closes the strip
and drops the question, as Esc does. The question stays on screen even when its work ends
while it is up, and a second `^d` then stops nothing and says so. The counts beside the
tabs are live work: `Subagents (0)` can sit beside a question still standing for a row
that has ended. Esc closes the strip with its question — the watch beneath it stays — and
`↑` on the first row closes the strip and everything under it.

## Agent files

An agent file is a named subagent written down in a Markdown file: a prompt you reuse, with
the parameters it takes and what it may do. `/subagent @<name> <arguments>` starts it, and the
assistant can start one by name too. It runs as any subagent you start does (see Subagents
you start), with the limits its file and your settings give it.

### Where the files are

- **The project's**: `.flow-assist/agents/*.md` in the project, the git repository holding the
  shell's directory (the directory itself when there is none). They are read only inside
  `shell.roots`, by real path, as the project instructions are: with no roots set none is read
  (`/subagent @` says so), and a file that is a link out of the roots is reported as an error
  and not read.
- **Your own**: `~/.config/flow-assist/agents/*.md`.
- **A plugin's**: the files its manifest lists under `agents`, named `<plugin>/<name>`; only
  an enabled, trusted plugin's are found (docs/plugins.md, "Agents").

A file is read each time it is needed, so a change takes effect at the next start. The name
is the file's name without `.md`: letters, digits and `-`. `@<name>` takes the name as written
or, for a plugin's agent, its short name when exactly one plugin agent has it. A project agent and one
of your own with the same name: the project's is offered, and `/subagent @` marks yours as
shadowed. A file larger than 32 KiB, or with any error, is not an agent. `/subagent @` lists
what each error is, as `path:line: message`, and starting a file that has errors says so.

### The file

A header between two `---` lines, then the prompt:

```markdown
---
description: Review a branch against the project's rules
params: ticket, branch?
tools: repo
auto: reads
model: deep
---
Review the changes for {{ticket}} on branch {{branch}} (the current branch when empty).
Read the diff, then answer with the findings, worst first. In a code block, braces such as
{x} are left alone.
```

- `description` is required, one line, and is what the listing and Tab completion show.
- `params` names the values the prompt takes, separated by commas; a trailing `?` makes one
  optional, and the optional ones come after the required ones.
- `tools` narrows the tool groups the agent may use (see What it may do).
- `scope` names a scope the agent runs under (see Scopes, below). The scope's `tools:` is
  then the run's exact tool list and the file's own `tools:` is not used; the scope's
  `auto`/`writes` override the file's (still capped by `agents.maxAuto`), and a scope that
  states a `model:` sets what the run runs on; a file with no `scope:` reads as these
  bullets say.
- `skills` names skills loaded into the run's system prompt (see Skills, below).
- `auto` is `ask`, `reads` or `all`; without it the agent asks.
- `model` names the ROLE the agent runs on — a role your config marks on a model (see
  Which model it runs).
- `writes` is `allow`, `ask` or `deny`; without it each write and command waits for your
  y/n (see What it may do).
- `on-ask` is a JSON list of reaction rules for the run's y/n and question pauses (see
  How it answers the night's questions).
- The prompt spells each parameter as `{{name}}`. A `{{name}}` that `params` does not declare is
  an error, and so is a declared parameter the prompt never uses. A value left out of an
  optional parameter is the empty text. Single braces are left alone.
- An unknown or repeated key is an error.

### Arguments

After the name, values go in the order `params` lists them. The last parameter takes the rest
of the line whole; an earlier one takes one word, or `"several words"` in double quotes. A value
can also be written `name=value` (`name="several words"`), before the positional ones. A
required parameter with no value is asked for, one block at a time in the place of the field
(`@<name>: <param>`); Esc, an empty answer or a dismissed question starts nothing and puts
the line back in the field. An unknown parameter, one given twice and too many values are
refused with a line that keeps what you typed.

### What it may do

`auto` is what the agent asks for, and `agents.maxAuto` (`ask`, `reads` or `all`; `reads`
when unset) is the most you allow: the agent runs in the lower of the two. At `reads` a file
that says `auto: all` runs in `reads`. `config set agents.maxAuto all` lets such a file
run without asking; the assistant can never set it. A command still asks unless `shell.autoRun` is on, as for any
subagent you start (docs/safety.md, "Asking less").

`tools` narrows the groups of tools: the agent gets the `core` group and the groups the
file lists, and nothing else (without `tools` every group is available). It does not make the agent read-only: the `core` group stays
whole, with `memory` and `config_set`, which asks; and a group the file lists keeps
its writing tools — what a run does with them is `writes`, below. A group named in the file that is not loaded is left out, and
a note says so at the start. A subagent or task the agent starts has the same groups, or fewer.

`writes` is whether the work may change anything at all: `ask` (the default) waits for
your y/n on every write and command, `deny` makes a read-only run (the write tools and
run_command are not offered at all, and a write behind another name is
declined), and `allow` runs each write the auto mode with `shell.autoRun`
answers — never `config_set`, an unlisted `web_fetch` or a plugin's `run_command` — and
says each one in the log. Wherever the agent is started by name, the file's
`writes` is what the work gets: its own `writes` argument does not move it. Only your
file grants `allow`; a model asking for `allow` in a plain task is answered as `ask`.
A pipeline honours the same grant as the chat: an `allow` file's writes run without the
y/n and each is said, while the night's leash is the lower of the file's `auto:` and
`agents.maxAuto`; at `ask` the pre-authorization does not stand and every write becomes
the unattended ask's (declined when nobody answers).

### How it answers the night's questions

A file may carry `on-ask`, a JSON list of rules that answer the y/n and question pauses
of its run when nobody is there. Each rule has a `match` and a `do`:

```markdown
on-ask: [{"match":{"tool":"run_command"},"do":"decline"},{"match":{"kind":"question"},"do":{"answer":"main"}}]
```

- `match.kind` is `y/n` or `question`. A settings-file question is never a rule's to
  answer — it is always yours. `match.tool` names a tool exactly; `match.pattern` is a
  regular expression over the tool's NAME. A rule is scoped by the kind and the tool's
  name/pattern, never by an argument: there is no key for one, and a pattern never reads
  one.
- `do` is `decline`, `accept`, or `{"answer": "…"}`. A rule may always decline. `accept`
  is only the permission the run's `auto` mode (after `agents.maxAuto`) already gives:
  beyond it the rule is ignored and the log says so once per run. An accept never lifts
  a command without `shell.autoRun`, `web_fetch`, `config_set` or a tool's own write
  flag. A decline rule is an ask's: it does not revoke a write the file pre-authorizes
  with `writes: allow` — in a pipeline as in the chat.
- `{"answer": "…"}` answers a question in the run's own voice — redacted as any model
  text is, and never as you. Use it for a question the file can answer from what it
  already states. It answers only the questions the run itself puts; a question you open
  yourself — one asked in the chat, or a `/subagent` parameter you fill in by hand — is
  always yours to answer.
- An ask no rule matches is the mode's, and a question nobody answers is the
  `pipelines.askWaitMs` wait's, exactly as without a file.
- A bad rule refuses the file by name and line, as any header error does.

A card that asks shows the chat above it: up to five lines the conversation drew just
before the question, secrets removed and each cut to 200 code points — so a question
read far from its chat still carries what led to it.

### Which model it runs

`model:` names a **role** — `fast` or `deep` — never a model id: the file is yours to carry
between machines, and the model ids are each config's own. A role is a mark your config
puts on a model of a provider (`ai.providers.<id>.models.<model>.role`; docs/config.md,
"Models and roles"): the model carrying it, within the provider the conversation runs on,
is what serves the work — several models may carry one role, and the first model the
provider's catalogue holds that carries it is the one the role resolves to. Without a
`model:` line — and for a subagent or task that names no role — the work runs the model of
the conversation that started it: the chat's (what `/model` chose for that session, else
the config's first model; see The model this conversation runs), or for a task a subagent
starts, that subagent's.

A role the conversation's provider holds no model for is not an error: the work runs on
that same model and one note says so (`role "deep" is not held here (RWB) — using the
conversation's model`).

A model is what you pay for on every request the work makes, so ask for a role only when
the job needs it: a cheap one for a read, `deep` for one with a big context to hold.

### Trust

An agent file is somebody else's instructions, so what you have not started does not run on
the assistant's word.

- A **project file** asks at its first start, and again after its content changes or a scope
  the file's `scope:` resolves through changes (see Scopes, "Trust"): a y/n shows the file's
  path, its description, the tool groups, the auto mode after the cap, the
  `writes` it states with what each means (see What it may do), the role it runs on
  when the file names one (`model: deep (a role your config marks on a model)`), the
  parameters and the size of the prompt. `y` starts the agent and remembers this content; `n` starts nothing.
- **Your own file** is recorded at your start and asks nothing.
- A **plugin's file** follows the plugin: a plugin that is installed, trusted and enabled
  may start its agents without another question. `plugins install` trusts a plugin, and so does an
  installer that runs `plugins trust … --yes` as it installs, its agents with it; a plugin
  linked to a development checkout changes its agents without a new trust.

The record is `agents.accepted.json` in the config directory, and it holds the hash of every
scope file the file's `scope:` chain stands on beside the agent file's own (see Scopes,
"Trust"). A start made from a command the assistant runs records nothing.

### The assistant starts one

The system prompt lists the agents the assistant may start, up to twenty: those of the
project and your own that you have started with their current content, and the plugins'. The
`subagent` tool takes `agent` and `args` (an object of the parameters); its `task` is then
only extra instructions, added after the prompt. Its `model` takes a role your config
marks on a model too, as the file's own `model:` line does — and the call's role wins
over the file's; a plain task may name one the same way. A child runs on this
conversation's provider either way — a role resolves within it, never across — and a
role it holds no model for runs the work on the conversation's model, with one note
(see Which model it runs); the one way a child's model crosses to another provider is a
scope's `<provider>/<id>` ref (see Scopes). The agent runs as a background
task whose `writes` says what it may change (see What it may do): `ask` (the default) waits for your y/n on
every write and command, `deny` is a read-only run, `allow` runs each write unasked and says each one in
the log. Its result comes back to the assistant as any task's does. A call that names an agent you have not started, an unknown parameter or a missing
one is answered with why, and nothing starts. The assistant never asks you to trust a file;
start it once yourself with `/subagent @<name>`. A file it cannot start yet (never started by you,
or changed since) is named in one more line of the list, by `@name` and its mark only, so it can ask
you to start that one once.

An agent never starts itself: the conversation running an agent file, and every conversation
it started, leaves that file out of its list and has the `subagent` call for it refused, with
a reply that says it already is that agent and should do the work itself. A child of one
agent that runs another may start neither. The file is the same file whatever its name.

### The reviewer

The convention's reviewer is an agent file named `reviewer.md` —
`/subagent @reviewer <the design doc>` starts it:

```markdown
---
description: checks work against the design and ends with a verdict
writes: deny
auto: reads
---
You are the reviewer. Read the design document the task names, then the working
tree. The DESIGN is the checklist — not the plan the code was written from. Walk
its promises one by one and say where each stands: implemented (name the file
and line), missing, or changed by a recorded decision.

End your report with exactly one line:
Verdict: approve
or
Verdict: needs fixes: <one line per finding>
```

The verdict line is the last line of the review's report. A completion claim in the
final answer names the verdict of an `@reviewer` run it stands on: "done", "ready" or
"fixed" on the task as a whole, with no verdict behind it, says what was done and what
remains instead. A review you start by hand reads the design, never the plan the code
was written from; the routed run below checks the draft answer against the plan instead.

The host makes that a record rather than a convention: a delivered report's last
`Verdict:` line is parsed into the session, and a claim-shaped final answer names the
newest verdict the record holds — a session that already reviewed pays no second run.
Where the record holds none, the host routes exactly one `@reviewer` run over the draft
answer and the plan; the claim names the verdict it returns, or reads "claimed, not
verified" when the review left none or no `@reviewer` file you have trusted can run.
`ai.reviewer` decides the seat: `off` (the default) keeps the prompt-only rule and fixes
nothing, `on` routes the run unasked, `ask` puts one y/n first, and a no leaves the
answer exactly as written. Set it with `config set ai.reviewer on`. The fixed answer
ends on a line like `Stands on the reviewer's verdict: approve — reviewer`.

## Scopes

A scope is the lens a run sees through: the exact tools the model is offered, the mode its
skills arrive in, the parts of the prompt it is not given, the model it runs on and the
leash it wears. It is composition, not a prompt — a scope file has a header and no body. An
agent file names one with `scope:` (see Agent files, "The file"), and `/scope <name>` names
one for the next `/subagent @<name>` start (see `/scope`, below); an agent file with no
`scope:` and no `/scope` behind it reads as the sections above describe.

A chat session can wear a scope too: `/new @@<scope>` starts one that sees through that
lens — the scope's exact `tools` allow-list, its skills mode, its dropped prompt parts,
its `model` and its leash (`auto`, `writes`, never above `agents.maxAuto`; `writes: deny`
offers no write tool at all, as for a subagent). The scope is resolved at the start, saved
with the session's file and comes back with it on `/resume`. The session's skills arrive
by the scope's skills mode: under `preload` the scope's `skills-list:` bodies are framed
into the session's own system prompt at its first request — the same framing an agent's
start makes — and the start's note says `skills … preloaded` (a subagent or task the
session starts gets the skill the same way, in its own system prompt, never twice); under
`listed` only the index lists them (a scope that names skills carries the `skill` tool by
itself; a scope that excludes the tool starts with a note saying so). The lens cannot change while the
session lives: a different lens is a new session — `/clear` in a scoped session keeps the
same lens, `/new` opens an ordinary one. While the lens is in force the chat's hint row
carries `scope <name>` beside the mode. The session's own turns and everything it starts
(a subagent, a task, a tool's run) see through it. In the session picker, `^n` opens a
chooser of the scopes instead of starting at once when `plugins.assistant.pickerScope` is
`true` (off by default), its first row `no scope` for an ordinary session.

The keys a scope states:

- `tools` is the exact allow-list of the tools the run is offered, by the names the model
  sees them by: `read_file`, `todo`, or a clash-qualified `notes:card` — never a group id,
  never a slash. Nothing else is offered: no `core` group for its own sake, no `tools_load`
  unless the list names it, and a call to any other tool answers `Unknown tool: <name>`.
  A scope that names skills carries the `skill` tool beside what `tools` lists, without
  writing it there (see Skills mode).
- `skills` is the mode the run's skills arrive in: `none`, `listed` or `preload` (see Skills
  mode, below).
- `skills-list` names the skills the scope preloads, comma-separated, each `<plugin>/<name>`
  with a required slash — a plugin's skill only (a project or person skill has a plain id and
  belongs in the agent file's `skills:`). The names union along the include chain and are
  preloaded under the `preload` mode — into the run's system prompt, for a child and for a
  session started under the scope; under `none` or `listed` they are kept but not preloaded,
  and the start notes that the index lists them (or, when the tool was excluded, that the
  allow-list leaves out `skill`). `skills-list:` alone implies `preload`; `skills: none` or `skills: listed`
  beside it in one file is an error. A scope that names skills is also the run's skills
  index: the list in the system prompt names those skills only, never every skill the host
  holds (see Skills mode).
- `drop` names the prompt parts the run is not given: `agents-md` (the project's
  instructions), `memory` (the memory block), `agents-list` (the agent files the assistant
  may start), `children` (what runs below the conversation), `summary` (the compacted
  summary), `screens` (the screens block — a chat's, so an agent start has none to drop), or
  the single word `all`.
- `model` is a model ref: a class (`default`, `fast`, `deep`) or `<provider>/<id>` (see The
  model a scope names, below).
- `auto` and `writes` are the leash — the run's auto mode and what it may change — never
  above your `agents.maxAuto` (see Agent files, "What it may do").

### Where the scopes are

- **The project's**: `.flow-assist/scopes/*.md` in the project, read as the project's agent
  files are: only inside `shell.roots`, by real path, a file that is a link out of the roots
  reported as an error and not read. With no roots set no project scope is read, and
  `/scope` says so.
- **Your own**: `~/.config/flow-assist/scopes/*.md`.
- **A plugin's**: the files its manifest lists under `scopes`, named `<plugin>/<name>`; only
  an enabled, trusted plugin's are found (docs/plugins.md, "Scopes").

The name is the file's name without `.md`: letters, digits and `-`. One namespace serves all
three places, so a scope includes one of another place by name, and a plugin's as
`<plugin>/<name>`. A project scope and one of yours with the same name: the project's is
offered and yours is marked shadowed. A file larger than 32 KiB, or with any error, is not a
scope; `/scope` lists each error as `path:line: message`. The names `global` and `bare` are
built in — a file may not take them.

### The file

A header between two `---` lines, and nothing after it:

```markdown
---
description: Every tool but close_tab, without the project's instructions or your memory
include: global
exclude: close_tab
drop: agents-md, memory
model: fast
---
```

```markdown
---
description: The repo's reads and nothing else
tools: read_file, search
---
```

- `description` is one line, optional, and is what `/scope` and its completion show.
- `include` names the scopes this one inherits, separated by commas.
- `exclude` names tool names and prompt parts to remove after the union (see below).
- `tools` names the tools the run uses, as the model sees them.
- `skills` is `none`, `listed` or `preload`.
- `skills-list` names the skills the scope preloads, each `<plugin>/<name>`.
- `drop` is a comma-separated list of prompt parts, or `all`.
- `model` is a class name or `<provider>/<id>`.
- `auto` is `ask`, `reads` or `all`; `writes` is `allow`, `ask` or `deny`.
- An unknown or repeated key, a malformed value and an unclosed header are errors, as in an
  agent file.

### Include, exclude and the two built-ins

`include` is multiple inheritance, walked in the order written and ending with the file
itself. `tools` and `drop` are sets: the union of the chain and the file's own, then every
`exclude` in the chain removes from it — a tool a parent brought in and a tool the file
itself lists alike, and an item that names nothing is no error. `skills-list` is a union like
them: the chain's names, includes first and then the file's own, no duplicates — the same
name in a parent and a child is one entry, and a name twice in one file's list is an error.
`skills`, `model`, `auto` and `writes` are last-wins: the last scope in the chain that states
one, the file itself last, so the order of `include` decides them. A stated `skills:` beats
the mode a `skills-list:` implies — `include: bare` states `skills: none`, so a file that
includes `bare` and wants its list preloaded states `skills: preload` beside it. A cycle in
`include` is an error naming the chain (`include cycle: a → b → a`).

A chain that names skills — a `skills-list:` name, or a `preload` / `listed` mode — carries
the `skill` tool in its resolved `tools` whether or not the file writes it there: a scope
that named a skill it may not load would be a scope with a hole in it. An `exclude: skill`
(or `!skill` in a chain that includes `global`) takes the tool back out; `skills: none`
carries no skill tool at all, and a scope with no tools stays with none.

Two scopes are built in:

- **`global`** is the whole lens: every tool, `skills: preload`, nothing dropped.
- **`bare`** is the empty one: no tool, `skills: none`, every prompt part dropped.

Nothing is inherited unasked: a scope with no `include` is `bare` plus the keys it states
itself, so the second file above offers exactly `read_file` and `search`, loads no skills and
drops every prompt part. `include: global` is the way to inherit everything and take away
what you do not want — the first file above offers every tool but `close_tab`. A `tools:`
line on a scope that includes `global` joins that every-tool set rather than narrowing it.

### Skills mode

- **`none`** drops the skills index from the prompt and the `skill` tool with it.
- **`listed`** keeps the index — what there is to load — and loads nothing ahead of time.
- **`preload`** shows the index and loads the agent file's own `skills:` names first, then the
  scope's `skills-list:` names, framed into the run's system prompt after the index (see
  Agent files and skills); `global` states it. A session started under such a scope gets the
  scope's `skills-list:` bodies the same way, at its first request, and the start's note
  reads `skills … preloaded`. The system prompt is where the body survives a compaction (the
  history becomes a handoff) and stays the same for every run of the same agent — the task
  is the run's first message, never part of it. A chain that names skills and states no
  `skills:` resolves to `preload`.
- Under `none` or `listed` a scope's `skills-list:` names are not preloaded and the start
  notes that the list was ignored — the index lists them, or the allow-list leaves out
  `skill` when the tool was excluded: the scope still says what it would carry.
- The index a scope shows is the scope's own. When the scope names skills (its
  `skills-list:` is not empty), the list in the system prompt names those skills only, and
  the "skills list changed" note speaks of the same set; a scope that names none shows the
  whole index, as an unscoped run does.
- A scope whose resolved `tools` list leaves `skill` out — the tool excluded (`exclude:
  skill`, or `!skill` with `*`) — states no index at all, and gets no "skills list changed"
  note either: the model cannot load a skill it has no tool for. A scope that names skills
  carries the tool by itself, so only an explicit `exclude:` leaves it out. A preloaded
  skill is still in the system prompt.

### The model a scope names

A scope's `model:` is a model ref, not the role word of an agent file: a class — `default`,
`fast` or `deep` — or `<provider>/<id>`. A class resolves within the run's provider, down a
ladder: the class asked for, then the nearest classes below it (`deep` → `fast` →
`default`, `fast` → `default`), then the first model the provider's catalogue holds, then
the first model anywhere. Every rung but the asked one comes with one note saying what was
used (`model class "deep" is not held here — using "fast"`). A ref that names a provider
resolves against that provider's catalogue, whatever provider the conversation runs on; a
bare id resolves within the run's provider. Nothing is an error: a ref that resolves to
nothing leaves the run on the conversation's model, with a note.

A scope's `model:` stands in place of the agent file's `model:`; the `subagent` tool's
`model` argument, a role, wins over both (see Which model it runs).

### Trust

A scope is somebody else's composition, and the model can write project files — a scope file
among them. A start records the agent file's hash together with the hash of every scope file
its `scope:` resolves through, in `agents.accepted.json`; a scope of that chain edited after
the start makes the agent changed, so it asks again at your next `/subagent @<name>` start —
and the assistant may not start it until then. A plugin's scope follows the plugin, as a
plugin's agents do, and has no record of its own.

### `/scope`

- `/scope` alone lists the built-ins and the scopes found: each one's name, description and
  source (`project`, `person`, `plugin <name>`, `built-in`), a shadowed one marked, the
  pending choice marked `pending`, what a scope's skills resolve to when it names any
  (`· preload: a/b, c/d` under `preload`, `· skills: none` or `· skills: listed` beside names
  it does not preload), and every broken file with its errors.
- `/scope <name>` sets the scope for the next `/subagent @<name>` start in this conversation,
  in place of the agent file's own `scope:`. It is one-shot: the start uses it and clears it,
  and a chat turn or a tool round neither uses nor clears it. A name no place offers is
  refused (`/scope: scope "x" is not found — /scope lists them`) and the pending choice
  stands.
- `/scope none` clears it, and the next start uses the agent file's own `scope:`.

`/scope` arms the next `/subagent @<name>` start only; a session's own lens is set when the
session starts — `/new @@<name>` — and is not changed by `/scope`.

The pending choice is the chat's own — not the config's, not the session's — and a new
conversation starts with none.

## Skills

A skill is a directory of instructions the model loads into the current conversation when a
task calls for them: a way to write a ticket, a checklist for a release, the notes for a tool.
An agent file (above) starts a separate subagent with a prompt of its own; a skill starts
nothing — its text joins the conversation you are in, and the assistant follows it there.

### Where the skills are

- **The project's**: `.flow-assist/skills/<name>/SKILL.md` in the project, read only inside
  `shell.roots` as the agent files are (with no roots set none is read, and `/skill` says so).
- **Your own**: `~/.config/flow-assist/skills/<name>/SKILL.md`.
- **A plugin's**: the directories its manifest lists under `skills`, named `<plugin>/<name>`;
  only an enabled, trusted plugin's are found (docs/plugins.md, "Skills").
- **A plugin's, served**: skills a plugin serves through its `skills` hook, named
  `mcp/<server>/<skill path>` — the host reads the server from the id's second segment
  (docs/plugins.md, "Skills a plugin serves"). Only a loaded, enabled and trusted plugin's are
  found, and the person trusts each served skill on its own.

The name is the directory's name: letters, digits and `-`. A project skill and one of your own
with the same name: the project's is offered, and `/skill` marks yours as shadowed. A plugin's
skill is reached by its short name while no other plugin's skill has it. A served skill is
named by its whole id (`mcp/<server>/<path…>`), never by a short name; its `path` is a
resource URI (`skill://…`), not a directory the host reads, and its files are the ones the
plugin's listing names. A skill is read each time it is needed, so a change takes effect at
the next use.

### The file

`SKILL.md` has a header between two `---` lines, then the instructions:

```markdown
---
name: new-ticket
description: Write a ticket from a rough note, in the team's format
---
Turn the note into a ticket: a one-line title, the problem, the expected result.
The format is in references/format.md; read it first.
```

- `name`, when present, is the directory's name; another value is an error naming both.
- `description` is required, and is what the listing and the assistant's list show.
- Any other key (`license`, `allowed-tools`, …) is read and ignored, so a skill written for
  another assistant loads as it is; `/skill` notes the ignored keys once. A skill grants no tools
  and picks no model.
- Values may be quoted, or written as `>` and `|` blocks; the instructions are not a template:
  `{{…}}` is left as written.
- A `SKILL.md` over 32 KiB is an error, never a cut. `/skill` lists the errors as
  `path:line: message`, and a skill with one is not offered.

Files beside `SKILL.md` (a reference page, a script, a template) belong to the skill; the
instructions can point at them. A directory may hold up to 256 files and 2 MiB, and a link that
leaves it is an error.

### `/skill`

- `/skill` lists the skills: each one's name, description, source and trust, the keys it
  ignores, its errors and the ones another skill shadows. Tab completes names.
- `/skill <name> [text]` sends a turn: the skill's text, framed as the skill's own words and not
  yours, then your text (`apply this skill` when you write none). The chat shows the line you
  typed.
- `/skill trust <name>` records a skill without loading it.
- A served skill's row names its source `MCP server <server>`; loading it reads the text
  through the plugin that serves it.

`/skill <name>` and `/skill trust <name>` are refused while an answer is running or a
question waits; the line stays in the field.

### Trust

A skill is somebody else's instructions, and the files beside it are part of what the model is
told to use, so trust covers the whole directory: every file in it, by content.

- A **project skill** asks at your first `/skill <name>` or `/skill trust <name>`, and again
  after anything in its directory changes: a y/n shows the source, the path, the number of
  files and their size. `y` records this content (and `/skill <name>` goes on to load it); `n`
  records nothing. Esc closes the question and gives the typed line back to the field.
- **Your own skill** is recorded at your first use and asks nothing.
- A **plugin's skill** follows the plugin, as a plugin's agent does; a plugin linked to a
  development checkout changes its skills without a new trust.
- A **served skill** asks at your first `/skill <name>` or `/skill trust <name>` as a project
  skill does, and again when the listing's hash changes: the y/n shows its `MCP server
  <server>`, its URI and its file count (the plugin holds the bytes, so there is no size). Its
  record is its own — `skill:mcp:<server>:<uri>`, held against the listing's hash — and
  trusting the plugin never covers what it serves.

The record is `agents.accepted.json` in the config directory, beside the agent files'. The
assistant loads only a skill whose current content is recorded, or a trusted plugin's; any other
skill is neither listed to it nor loaded, and a call that names one is told to ask you to run
`/skill <name>` once. A command the assistant runs records nothing.

### What the assistant sees

The system prompt lists the skills it may load, one line each (`name — description`, the
description cut at 200 characters), sorted by name, thirty at most and then `… N more`. The
`skill` tool takes `name` and returns the instructions framed with their source and path; with
`file` it returns one file beside them, by a path inside the skill's directory. A file's text is
cut at the tool-result limit (40 000 characters, or `ai.toolResultMaxChars` when that is lower).
A skill that cannot be read answers as an untrusted one does.

A loaded skill is not stubbed or cut as other bulky results are. After `/compact` or an
automatic compaction the summary names the skills that were loaded, and the assistant loads
them again before relying on them.

While the conversation's history holds a loaded MCP-served skill, the auto mode is held at
ask: `all` runs no write and no command, whatever `shell.autoRun` says, and the hint line
reads `auto: writes (held: mcp skill)`. A subagent started from it is held the same way; the
skill leaving the history (`/compact`, `/clear`, `/new`) lifts the hold. A loaded disk skill
holds nothing (docs/safety.md, "Asking less: the auto mode and `shell.autoRun`").

A file beside a skill can be read, not run from the skill's directory: `run_command` keeps its
y/n and its fence of `shell.roots`, and a skill's directory gives it no exception.

### Agent files and skills

An agent file's `skills:` key names skills (comma-separated, a plugin's as `<plugin>/<name>`)
that are loaded into the run's system prompt when it starts, after the skills index. A scope's
`skills-list:` names skills the same way, each `<plugin>/<name>`; under the scope's `preload`
mode the run loads the file's names first and then the scope's, a skill both name is framed
once, and a scope-named skill carries `(scope <name>)` in the start's note and in a refusal.
A chat session started under a `preload` scope gets the scope's `skills-list:` bodies the same
way, at its first request. Under `none` or `listed` nothing is preloaded, and the start says
the skills list was ignored.
Each must be one the assistant may load, as above: a start that names a missing, ambiguous or
untrusted skill fails, saying which and what to run, and nothing starts. The bodies together,
framed, are limited to 64 K characters. The agent keeps the `skill` tool. The start note and the
journal list the skills. A pipeline run preloads no skills at all — neither the file's `skills:`
nor a scope's `skills-list:` reaches its system prompt.

The run's first message is its task: `The person's task: <prompt>` for a subagent,
`Task: <prompt>` for a background task (the person watching sees the words alone). The
system prompt carries the standing rules only — the worker prompt, the frame note, memory,
the project's instructions, the agents list, the skills index and any preloaded skill, the
summary — so two runs of the same agent with different tasks send the same system prompt
and the provider's cache covers it up to the task.

## The hint row, and the `? keys` dialog

Every modal draws its hint row from its own table of `cap label` tokens — the keys that
act there. A token is kept whole, never cut mid-token: when the row runs out of room the
later tokens drop out, and `? keys` is the last one that stays, so even a narrow panel
shows the way to the full list. Three rows stand outside those tables and carry no
`? keys`: the watch box's state row (`x stop · Esc back`), the chat's row in shell mode
(the directory, then `⇥ path · ↑↓ history`) and the `/context` panel's own line
(`/compact summarises · … · Esc / ⏎ close`).

`?` opens a mini key dialog over the screen: the screen's whole table, one `cap label`
row each, scrolling when it is taller than the screen, with `Esc close` under it; `Esc` or
`?` closes it, and every other key — the mouse included — belongs to it while it is up.
It opens on the chat (with an empty field), the session picker (with an empty filter or
rename field), a command panel, the pager, the log, `:help`, a `/btw` dialog, and a
question or y/n block — on any screen with a text field or filter it opens only while that
field is empty; with text in it, `?` is a character you typed. The `/diff` viewer's help
key — bound to `?` by default, `config set keys.diffHelp` moves it — opens this same
dialog, and its hint row draws the binding's own cap.

## Clicks and folds

**Click what you want to read.** Everything the chat folds — a turn's tool calls and thoughts,
a background shell's output, a command's capped output, a watched child's rows — opens where
you click it: on its fold line to open it, anywhere inside it to close it again. A block opens at its first row, so a
long one starts where it starts; a drag is still a selection and never folds anything.
A fold line is underlined while the pointer is over it, and so is a row of the session
picker or of a command's panel, where a click puts the cursor (⏎ still
opens); nothing else changes under the pointer. `config set ui.hover false` keeps the
mouse and drops the motion reports, for a terminal or a slow link that feels them.
A block opens where it is, however tall — a build's output, a turn of dozens of
calls: its rows run down under the scroll (what the assistant said between its tool
calls is never folded, however long), its first row under the pinned question, and a
click inside it closes it again with that first row staying put.
`^o` is the same thing for the whole screen: with anything folded it opens the next
level — the stretches first, then the records inside them — and once everything
is open it closes it all (`config set keys.details <key>` moves it; `^r`
works too).

## How a turn reads, and `/notes`

A turn reads in the order it happened: what the assistant said, the diff of the
file it changed, what it said next, the answer. Every text the assistant writes is drawn
in full, in the normal colour, where it was written, from its first token — a step's text
is never dim and never folded. A round being written has a spinner beside it until it is
known to be the answer, which then gets the `ƒ`; a step before it keeps its place and its
ink. What folds is the work between the texts: each step's tool calls, a command's block
and a thought are one quiet line where that stretch began, folded away with everything in
it: `▸ + 3 commands, 1 read · 12s`. A thought starts a stretch of its own, so the work
folds between thoughts and step texts. The line counts what is inside by kind (a
`run_command` and a command's block are `commands`, a thought is a `thought`, `read_file`
and `list_dir` are `reads`, a write that is not a command is an `edit`, the rest `tools`),
carries `✗` for a failure, `✎` for a write that showed no diff and `‼` for a command that
asked you something, and says `Running command…` while one of them still runs. `· 12s` is
what the commands took, summed — never the stretch's own wall-clock time. A thought reads
`thinking…` while it is being written and `thought` once the turn has moved on from it.
A click opens the stretch one level — a line per thought, call and command
(`▸ thought: Now the tests.`, `▸ ⌁ read_file · ok`, `▸ ! bun test · ✓ 4s`) — with a blank
row between the records, and a click on one of those opens its own body: the thought's
text, the call's arguments and result, the command's output. A call's result shows its
first 8 lines and `… +N lines` for the rest. `^o` opens the
stretches first, their records a line each, then every record's own body, and folds it
all back on the press after that. A bright row ends the stretch before it: a step's text,
your `❯`, the answer's `ƒ`, a steer's `→`, a background result's `◆`, a change's `✎` title
— nothing of yours, and nothing waiting on you, is ever hidden inside a fold.
When a turn ends, its quiet line (how long it took, the tools, the tokens) ends with the
time it ended, `14:32`, or `27 Nov 14:32` when that was another day; a blank row stands
above it.
`/notes open` leaves the work between the texts on screen too, a trail line for each
step's calls — for the current conversation; `/notes step` goes back. To have it that way
from the start: `config set plugins.assistant.notes open`.

**A message you steered in mid-turn is answered under `→`.** The last thing the
assistant says after it picked your queued message up, and before its own answer or your
next message, is the answer to it: that text is marked `→` in the gutter under the `❯` of
the message it answers. It is one mark per message, on the last text the assistant wrote
after picking your message up and before the turn settled; when the turn's own answer is
the only text there is, `ƒ` alone marks it.

**A question the assistant asked you stays where it was asked.** Once you have answered
it — an option picked, your own words typed, or a dismissal — the block remains in the
conversation: the question under `?` and your answer under `→` (`→ dismissed` when you
gave none), saved with the session and drawn by `/export`. It is not part of what the
assistant is sent: your answer reaches it once, as the tool's result.

**An answer that falls into a loop is cut.** While an answer streams the chat watches it
for a sustained repeat — the same short stretch of text over and over — and, once the
repeat has run on for some four hundred characters, stops the turn where it began. What
was written before it stays as the answer, and the line under it, in the warn colour,
says what was dropped: `⚠ stopped — the answer was looping (2140 chars dropped); it is
not kept in the model's history`. None of it reaches the assistant: the next request
carries the kept answer and one line of the host's saying where it stopped, so the repeat
cannot come back to be repeated. The `⏎ continue` offer is there as after a turn that ran
out of rounds — Enter on the empty field sends "continue", and the assistant picks the
work up where it stopped, or writes the answer again from the start when the loop began
before any text was kept. `/export` says the turn was `stopped (the answer looped)`.

**The same tool call over and over ends the turn.** When the assistant sends the same call
— the same tool, the same arguments — three rounds in a row, the host ends the turn there
instead of paying for it up to `ai.maxRounds`: a model that does not revise a refused
call is not going to. Every call it made keeps its answer in the history, and the turn
closes with the host's line naming the tool and how many times it was sent; `⏎ continue`
is offered as after a turn that ran out of rounds. A call that changes its argument (or
another call between) is a new one, never a repeat.

## When the assistant asks you

**A question stops the turn until you answer it.** The assistant asks when your answer
changes what it does next, and the block takes the field's place while it waits; anything
you had typed is kept, not lost. The block always offers `Other…` for your own words.
On a question with one answer, a digit answers the option it numbers at once, and ↑/↓
move the cursor with ⏎ picking the row under it (or opening `Other…`). On a question
that allows several, a digit toggles the option it numbers, Space toggles the option row
under the cursor, and ⏎ sends the picks. Typing anything else starts an answer in your
own words: the field opens on what you typed, and ⏎ sends it. Esc leaves the answer field
and goes back to the list; Esc on the list dismisses the question — the assistant is told
you gave no answer and must not assume one (a question that is only a text field has no
list, so its Esc dismisses at once).

**A question waits out the sentence you are typing.** When it arrives while you are still
typing, the block does not take the field from under your keys: they stay the field's and
a line above the field says `? a question is waiting`, and the block comes up about half a
second after you stop. A message you send in that time is sent as usual — it queues behind
the turn, as any message does while an answer is coming. A `:` command line holds the
question off while it is open: run the line or leave it, and the block follows. Nothing is
answered for you either way; the question simply waits for you to finish.

**Several questions come one page at a time, with a submit page last.** When the
assistant asks more than one question in a call, the block becomes a small wizard: every
question gets a page of its own, and a tab strip under the title names them (a tick on a
tab means that page holds an answer). A page is answered the same way and commits what
its draft holds to move you on: a digit or ⏎ on a single-select option; digits and Space
to toggle option rows, then ⏎ to send the picks; or your own words, ⏎ to answer. ←/→
walk the pages at any time (they are the caret's keys while you are typing), so you can
go back, change a pick, edit your words or leave a question empty; nothing is sent until
the end. The last page sums the call up: every question with the answer its ⏎ will
send, or `(not answered)`. Its ⏎ sends the whole call once, and that is the only answer
the assistant gets. Esc leaves the answer field first; Esc on the list (or on the submit
page) dismisses the whole call, and the kept rows read `→ dismissed` for the questions
you did not answer.

## What `/usage` shows

**Tokens spent, by the day and the model that spent them.** `/usage` opens with this
session's own line — what its rounds spent so far, the share of that input that came
from the cache (or `no cache reported` where the provider says nothing of it), and the
context window as the `context` screen reads it — and under it the report's tables: one
row per local day, per session and per model.

What each row counts is what the provider itself reported, counted as the providers
count it. `prompt` is everything a call sent — its uncached input and its two cache
figures together (Anthropic's `input_tokens + cache_creation_input_tokens +
cache_read_input_tokens`; an OpenAI-compatible server's `prompt_tokens`, which already
counts its cached share) — so `prompt` less cache read less cache write is the uncached
input, and it is never negative. `output` is the answer's tokens. The cache hit rate is
cache read ÷ `prompt`, both sides summed over the calls that reported cache figures —
a provider that reports none has no say in the rate and its days say `—`, never a zero.
Nothing in these tables is estimated: a call the provider said nothing about counts in
the calls and never in a token sum, and a cache figure the wire never sent is kept
unreported in its row — never a zero standing in for the provider's silence.

A session older than the recorder's rounds is folded in once, from the turn totals its
journal already carries — coarse, and named as such (`«model not recorded»`), never
split into buckets it never reported.

`/usage export` copies the day × model table to the clipboard and says what the copy
answered, exactly as `/copy` does.

`/usage all` widens the report from this project to every project's home under the
sessions root — what the whole machine spent, not just what its lid remember. `days:N`
(or `since:YYYY-MM-DD`, the day you name in your local calendar) cuts the rows at the
cutoff: `days:30` is your month. The two combine freely with each other and with
`export`.

## A side question: `/btw`

**Ask without entering the conversation.** `/btw <question>` asks the model one quick
question about the conversation so far and gets its answer without the exchange ever
becoming part of it: nothing of it is sent in a later turn — the model reads the
conversation exactly as it stood. It is a single request with no tools and no retries
(asking again is yours), and it runs beside whatever the conversation is doing — a turn
does not wait on it. An answer is given two minutes to come back: one that never does
fails with a timeout note of its own, and closing the session (or `/clear`) interrupts
an ask still running — the pair lands as an error note instead of waiting forever. The
exchange is recorded in the journal where it happened (the question, the answer, how
long it took, what it cost), and `/export` shows it among the rest.

**Where the answer is presented: `ui.btw`** — `chat` (the default) or `dialog`, set
live with `config set ui.btw dialog`. The two differ only in where you read it:

- **`chat`** lands the exchange where you asked it: the question and the answer as two
  rows of their own, marked `‡`, between the rows around them. While the answer is
  still coming the hint strip pulses `‡ btw` — in either mode.
- **`dialog`** opens the answer in a dialog of its own — the question as its title, the
  answer under it — and keeps the chat's rows clear of the exchange. One dialog at a
  time: the next answer replaces the one on screen. The dialog holds the keyboard while
  it is open: `c` copies the answer, Ctrl+F forks at the question (both moveable —
  `config set keys.btwCopy <key>`, `keys.btwFork`), Esc closes it, and an answer that
  does not fit scrolls (PgUp/PgDn, the wheel).

**The fork.** Ctrl+F in the chat forks at the newest finished aside — its answer's
quiet line names the key — or use the dialog's in `dialog` mode. The tangent becomes a
session of its own, titled with your question (see the fork among the session
commands), starting at the question and its answer, while what you said after the
question stays behind. Only a finished
aside can be forked, and only while its exchange is on screen: an answer still coming
or a failed ask is refused, and a replaced dialog's exchange is gone. A session with no
room to branch (the point the question was asked at has moved) is refused too, and the
note says to use `/fork`, which branches from where you are.

## Long answers

**A long answer stays at its first line.** The conversation follows an answer while it
fits; once its first line would scroll out of view, the conversation stops with that
line at the top, under your question, and the rest comes in below. PgDn or the wheel
reads on, and at the end the conversation follows again. Scrolled somewhere else, you
stay where you are; the next message you send brings you to the end.

**Back to the end in one step.** While the conversation is not at its end, a `↓` sits
in its bottom-right corner — `↓ new` once something has arrived since you left the end.
A click on it, or End, brings you back, and it goes. End is also the field's own key
(the end of the line): while your draft has text after the caret — on a later line
too — End moves the caret; at the very end of the draft, or with nothing typed, it
jumps. `config set keys.toEnd <key>` moves it.

## Where the chat sits: the panel and the whole terminal

**The chat sits beside what you are looking at.** By default it is a panel docked to
the right of a plugin's screen — a board and the conversation about it, both in view —
and the plugin's screen is laid out in the rest, as on a smaller terminal. On a terminal
under 120 columns the panel goes to the bottom by itself, and on one too short for both
(under 19 rows) the chat has the terminal until it grows again. The chat never covers a
plugin's screen: even in `full` the terminal divides while one is up, and the chat is the
panel for as long as it is there. A question
or a y/n from the assistant is always shown whole: a bottom panel grows to fit it, and
where that would squeeze the plugin's screen out, the chat has the terminal until you
answer.
**Ctrl+]** moves the keyboard between the chat and the plugin; the side that has it is
marked (the panel's frame, or the title bar, in the accent colour), and a click in
either side gives it the keyboard too — even over the log or the help. The keyboard
follows the click: with the log open beside the chat, a press in the chat goes on
typing into the field while the log reads on — `L` and `q` included, letters are
yours to type — while Esc closes the log and leaves your sentence be. Pressing the
log's side brings its own keys back: `L`/`q`/Esc close it there, and every other key
stops there. With the plugin at the keys the chat goes on
answering in its panel. **Ctrl+\\** folds the panel away and brings it back: on the
right it goes, and a running turn's spinner, seconds and word move to the plugin's
bottom row; at the bottom it keeps one row saying the same. Esc Esc in the chat folds
it the same way and hands the keyboard to the plugin; `F` or Ctrl+] brings it back.
Folding the chat away is not an answer: a y/n or a question the assistant is waiting on
stays open, the folded chat says `? waiting for you`, and it is there again when the
chat comes back (Esc still says no, or dismisses the question).
Both keys are the host's before any plugin's — a plugin that takes every key cannot
keep you from the chat — and both can be moved (`config set keys.chatFocus <key>`,
`keys.chatCollapse`) to another chord: Ctrl or Alt held, or an F-key. A key that types
would be taken from every field, so it is refused (the log says so) and the default
kept. They do nothing while the `:` line is open.

`/mode full` gives the chat the whole terminal — code, tables and diffs get every
column (with a plugin's screen up the terminal still divides: the chat never covers
what is on it). A chat with the keys wears the accent frame — the whole terminal,
or a docked panel with them. `/mode panel` docks it again.
The choice is remembered:
`/mode` saves it as `plugins.assistant.mode` (to `config.local.json`), so the chat
opens that way next time — `config set plugins.assistant.mode full` (or `panel`)
does the same by hand. A config that still says `window` here is read as `panel`.
Where the panel goes and how big it is:
`plugins.assistant.panel.side` (`right` or `bottom`) and
`plugins.assistant.panel.size` (percent of the width on the right, 35 by default; of
the height at the bottom, 40). A config that still says
`plugins.assistant.fullscreen: true` is read as `mode: full`.

What a plugin with screens can do — a tracker plugin (it is not part of this
repository), recorded against a mock tracker:

![A tracker plugin: the board, a filter by the person the chat says you are, an issue's card](demo/tracker-board.gif)

![The same plugin in the chat: an epic reviewed, a description fixed and an estimate set behind the y/n, a failed pipeline explained and retried](demo/tracker-chat.gif)

## The working tree beside the chat: `/diff`

**`/diff` opens what you have changed while the assistant works.** A terminal with room
puts the panel beside the conversation — the chat on the left, the tree on the right,
the field and its hints across the bottom of both — and a narrow one stacks it under the
field. It is live: a file the turn writes, a command you ran, an edit you made in another
editor all reach it within a second, and the panel takes no key from the field unless the
field is empty.

Each file is a row of its own with its status and how much it changed (`▾ M src/app.ts ·
+12 −3`) and, under it, the whole hunk with the file's own line numbers; nothing is
folded to begin with. `↑`/`↓` choose a file — the panel scrolls it into view — and a
click on a file, or `⏎`, folds it and opens it again: click anywhere on its block, its
row or one of its hunks. A fold survives a refresh: a file you closed stays closed
while the tree changes around it. `Esc` closes the panel, and so does `/diff` again; a
turn or a command that is still running takes the first `Esc` for its stop, and the panel
stays. A y/n or a question is answered first — the panel waits under it and comes back.
It closes with the conversation it shows: `/clear`, `/new`, `/resume`, the sessions
picker and a switch of session.

**What it compares against** is `HEAD`, named at the top. **What it shows is the
repository the shell is in** — its whole working tree at or above
the shell's directory, as `git status` reads it from a subdirectory — and it follows you
from one repository to the next as you `cd`; the folders beside it along `shell.roots` are
never in it, and a repository wider than `shell.roots` still shows whole: the fence is
where the assistant may read and write, and this is your own screen. Outside git there is
no "before" that would mean anything, so the panel says
`not a git repository` and draws nothing — and a folder that merely *holds* repositories
is outside git too: `git status` refuses there, and so does the panel. A repository nested
**inside** the repository you are in is a section of its
own, drawn after the section of the repository it stands under; sibling sections come in
walk order. A repository git cannot read is named as that — never shown as a clean tree.
`.gitignore` decides what git shows, a file over 2 MB and a binary file are
named and not drawn. It refreshes while the panel is up, and only then.

It is a view and nothing more: nothing on it reaches the model, the session or the
journal, and the assistant never runs git to produce it. A chat too small to hold both
says so — the diff panel needs the whole terminal: `/mode full` with no plugin's screen
up.

## The model this conversation runs: `/model`

`/model` with no argument opens a panel over the conversation, listing what your config
can name: `default` first — the first model, the one your config marks
`role: 'default'`, with its window — then your models grouped by provider, the provider
marked `default: true` first: a dim header with the provider's name (its mark said —
`RWB LLM · default`), then that provider's models, each with its window (`512k`) and the
role that names it (`small-model · fast`). A model of another provider shows as its ref
(`RWB2/big`). The row this conversation runs has its window in green, the others' dim;
the cursor opens on the reset row, so ⏎ there is the way back to the config's first
model. ↑/↓ move, ⏎ takes the row under the cursor and closes the panel, Esc closes it
and changes nothing.

`/model <name>` sets it in one line: a role your provider holds (`/model deep`), a model
id of this conversation's provider (`/model other-model` — the id a role maps to works
too), a ref for another provider's (`/model RWB2/big`), or `default`, which is the same
reset. The chat says the switch in one row that names the model it landed on
(`model: big-model · deep`), and the next thing you send runs on it: a turn already under
way keeps the model it started with, so a switch never lands in the middle of an answer.

The choice is the session's. It is saved with the session — and comes back with
`/resume` and from the sessions picker — and
it is never written to your config. A session that chose its own model stays on it
whatever the config says later; `/model default` leaves it with no model of its own, and
it runs the config's first model again. A new session (`/clear`, `/new`) starts there
too — a
switch is that session's, not a setting. A subagent or task you start runs this
conversation's model too, unless its role — an agent file's `model:` line, or the
`subagent` call's `model` — or a scope's `model:` ref names another (a `<provider>/<id>`
ref reaches another provider's model; see Scopes). The frame's title says which model the
chat is on, after its name: `ƒ Flow Assist (big-model)`.

A name your config does not know — a model id not in this conversation's provider's
catalogue, a role nothing defines — is refused with `no model or role "nope" here
(/model lists them)`, the line stays as
you typed it for a fix, and nothing changes. A session already on an id that left the
config after you chose it keeps running it: the catalogue is what you can pick from,
not what the session is bound by.

**The one edge: a big history on a smaller model.** Compaction runs on the conversation's
own model, and `/compact` sends the whole history it folds, so a session switched down
while its history is big may not fit the smaller window; the provider's error is what you
see, and nothing is lost by it. Compacting before you switch down is the way through
today — a compaction that folds a tail of the history instead of all of it is the change
this needs.

## The look

`ui.theme` is the app's appearance: `system` (the default) follows the terminal's own
light/dark scheme as it changes — macOS switches by itself and the terminal follows —
while `light` and `dark` pin one whatever the terminal says. It is set on the `:` line:

    :config set ui.theme dark

and it is read live: the screen repaints at once — the host's own side and the chat
alike. `:config unset ui.theme` follows the terminal again, and `:config get ui.theme`
says what is in force. A value written into `config.local.json` from outside a running
app is read at the next start — there is no file watcher.

The mode is `ui.theme` — not `theme`, which is your own palette record: a mode word at
`theme` is refused with a pointer to `ui.theme`. The `:` line is the host's, so with the
chat taking the keys it takes two: `Esc Esc` closes the chat (a docked panel collapses),
then `:` opens the line.

The setting is the person's: it has no mark for the assistant. A palette of your own is
still `theme` (`config set theme …`), which lays its colours over either scheme — see
[config.md](config.md).

## Images

To show the assistant an image — a screenshot, a mock, a diagram — drag the file onto
the terminal (or paste its path), type `/image <path>`, or press Ctrl+V (Cmd+V where
the terminal passes it on) for the image on the clipboard. It becomes an `[Image #1]`
token in your message, and Backspace takes the token away whole. While your message
holds one, a line under the field names the files it stands for
(`▣ 2 — #1 shot.png, #2 plan.png`), and the `^t more` hint opens one row per image,
each wearing its own `[Image #N]` — Ctrl+T again folds them into that one line.
`config set keys.attachPanel <key>` moves the key, and the hint follows it. PNG,
JPEG, GIF and WebP, up to 5 MB (`ai.images.maxBytes`) and 4 a message
(`ai.images.maxPerMessage`);
a bigger one is refused, never shrunk. The session keeps the file's path and hash, not
the picture, and reads it again after a restart. A tool that fetched images itself —
the screenshots attached to an issue — can show them to the assistant too, under the
same limits; the chat shows one `▣ shot.png · 400×300` row per image under the call,
never the image, and nothing the assistant reads can make the host open a file or a
URL as an image. A model that cannot take images: `config set ai.images.enabled false`.

## Bulky content

Bulky things — an image, a `!command`'s output, a large tool result — are sent to the
model in full in the turn they arrive in (a tool result past `ai.toolResultMaxChars`
excepted — see the cut below), and later as a one-line stub naming an id
(`[! brew update — exit 0 · 24s · 120 lines — recall("out:7d41e0aa")]`) that the
assistant reads again with its `recall` tool when it needs the content; the screen and
the session keep everything.

A tool result longer than `ai.toolResultMaxChars` (40 000, or a tool's own higher cap up
to 200 000) is cut before it joins the conversation: the head is kept, a short tail too,
and a note between them — `… [cut: 40000 of 91376 characters — the whole result is kept:
recall("res:…") returns it for one turn, or pipe this call's data to a command
(stdinFrom)]`. The note says how much is kept of how much and how to read the rest:
`recall` of the `res:` id returns the tool's own data while the host kept one (not over
1 MiB, not a tool that kept none) — whole while it fits the recall ceiling (200 000);
past it the note names the pipe — otherwise the cut copy — and piping the
call's data hands a command that same data. Data over 1 MiB is not kept, and a tool that
kept no data beside its text says so — either note says the rest is gone, so running the
tool again is the way to it. `recall`'s own result is never re-cut at the default cap;
past its 200 000-character ceiling it is cut like any result — the note names `stdinFrom`
while its data fits in the 1 MiB the host keeps.

An id keeps answering after `/compact` while the host kept the data: a tool result's data
comes back from the session's journal, a `!command`'s output from the run the journal
records, and an image from the image store, read again at the call and checked against
its hash. What the host never kept — a tool that kept no data beside its text, data over
1 MiB, an image whose file is gone or changed — answers in words, never with an older
copy: `recall: nothing matches "res:…" — … this id is of content the host never kept or
has let go`, or the image's own sentence.

Stubbing happens in batches, once the context passes
`ai.recall.threshold` of the window the conversation measures against — half by default —
or every ten turns (`ai.recall.everyTurns`), so the
provider's prompt cache is missed rarely; `/context` says how many items are stubbed.
One bound sits outside the batches: a tool result whose data is twice
`ai.toolResultMaxChars` long is whole in the turn the call works in and a stub from the
next turn on, instead of riding whole until a batch decides.
`config set ai.recall.enabled false` sends everything in full every time.

## Compaction

`/compact` folds the conversation the assistant sees into a handoff — the goal, what is
done (commits, paths, commands that worked), what is in progress and its next step, the
promises the design made that no task carries, the open decisions, the facts learned —
and a `── compacted ──` row marks the place; the screen keeps everything, and the
summary opens under the row. The chat does it by itself before a request would pass 80%
of the window the conversation measures against
(`ai.autoCompact.threshold`, 0.5–0.95 of that window — the window of the model the
conversation runs, so `/model` moves it too; docs/config.md, "Models and roles"), between
two requests so no tool call is parted from its result, and marks the row `auto`;
`config set ai.autoCompact.enabled false` leaves it to `/compact`. Compacting a history
bigger than the model's window fails at the provider — see The one edge, under The model
this conversation runs.

## Limits of a turn

Two limits bound one turn, and whichever is reached first ends it: `ai.maxRounds`,
the requests a turn may make (150 by default; 0 is no cap), and `ai.maxTurnTokens`,
the tokens its requests spend together (2,000,000 by default — each prompt without the
part read from the provider's cache, plus the answer; 0 is no budget). A background
task has its own round cap, `ai.taskRounds` (12 by default; 0 is no cap). The chat then
says where the turn stopped, naming the key that bounded it — `stopped after 150
rounds (ai.maxRounds) — ⏎ continue · last: <the last call>`, `stopped after 12 rounds
(ai.taskRounds) — ⏎ continue · last: <the last call>` for a background task, or
`stopped after 2.0M tokens (ai.maxTurnTokens) — …` — and Enter on the empty field, whose own row then reads
`⏎ continue`, sends "continue", so the assistant carries on where it stopped. Both
limits are yours to set, `ai.taskRounds` too; the assistant cannot change them.

## When a request to the model fails

A request that fails for a reason that passes is made again: a 429, 500, 502, 503, 504
or 529 (the provider is limiting, busy or failing), the same arriving as an error event in
the middle of an Anthropic stream, or a connection that could not be made or was lost
before the answer began. While a chat turn waits
its status line reads `LLM 429 · retry 2/10 in 3 s` and counts down each second, and the
log gets a line for each try; a subagent's or a task's wait, and a compaction's, is the log
line alone. A model request a plugin or a tool makes itself is repeated the same way,
without showing the wait. Esc ends the wait and stops the turn. A one-shot prompt says
each repeat on stderr, one line each.

A request is made again only while nothing of its answer has been shown. One that fails
after its first word fails as it is, so an answer is never shown twice and a tool call
never runs twice. Anything else a provider refuses (a bad token, a missing model, a
request too large) fails at once. A request that is still failing after the last try
fails with the provider's words and the count, `… — gave up after 10 retries`.

`ai.retries` is how many times a request is made again (10 by default; 0 makes one
request and no more). `ai.retryDelay` is the seconds before each (3 by default); a
provider's `Retry-After`, in seconds or as a date in the future, is waited instead, up to a
minute; `ai.retryDelay` is at most 60.
`config set ai.retries 0` turns it off; both are yours to set.

## Shell commands

### Your own: `!command`

`!command` in the chat runs a shell command yourself (`!bun test src/features`): it is
one folded line while it runs (`bun test src/features · 3s`) and stays folded, its tail
settled, once it ends (`· ✓ 4s`); the output lands in the conversation and the
assistant sees it with your next message, without spending a turn on it. Esc stops it.
Commands start where you started flow-assist, when that lies inside a configured root
(`config set shell.roots '["~/src/app"]'`); otherwise the first root, with a note
saying so. The directory is remembered between them, as in a terminal (`!cd pkg`;
only within the roots; variables are not kept; `/clear` and `/new` go back to that
same starting directory). A background task starts where its parent conversation's
directory is, not at that default.

### The assistant's: `run_command`

The assistant can run commands too — `run_command`, in the same directory and
drawn the same live way, and only after you confirm each one (`ai.disabledTools:
["shell"]` turns it off); several in a row are one line of the stretch, `+ N commands`,
that opens into a line per command, each opening to its own block. A folded command
that printed more than that says how much it holds (`· 40 lines`, or `· last 200 of
300 lines` when only the tail was kept). A click on a command's line opens its last
`runOutputLines` lines (`plugins.assistant.runOutputLines`) right where it is; `^o`
opens it, and everything else folded, in full. Limits:
`shell.timeoutMs` (120 s) and `shell.maxChars` (20000; the end of the output is kept).
A command the assistant runs may read an earlier tool result on its stdin — the text
exactly as the tool returned it, never cut — so it can count, search or save data it
already has without typing it out again; the confirmation says where the stdin comes
from (`stdin: result of search (call_3)`).

The assistant is told to change a file through a tool that writes it (`write_file`,
`edit_file`, `workspace_write`, a plugin's own write tool) and never through a command that
rewrites the file (`sed -i`, a python heredoc, `cat >`, `tee`): a write tool reports what it
changed and the chat draws that diff under the step, while a command reports only its exit
code and output — an edit made that way leaves no diff in the conversation. The shell stays
for running things (builds, tests, git). A command that writes a file is not refused.

### Commands that run on: background shells

A command that does not end by itself — a dev server, a watcher, `tail -f` — would
be killed at `shell.timeoutMs` and would hold the conversation until then. Started as a
background shell it runs on while you go on talking. It has an id (`sh-1`, `sh-2`, …),
no stdin, and its own process group.

**You start one** with a bare `&` at the end of a `!command`: `!bun run dev &`. It runs
at once with your whole environment (as any `!command`), in the conversation's directory,
and does not hold the field or a turn; a toast says it started and the line is kept for ↑.
Only a trailing, unquoted `&` counts: `a && b`, `a \&`, `a '&'`, a `&` inside a word-initial
`#` comment and `a & b` in the middle are left to the shell as plain commands. `!!command &`
stays an interactive command. A shell is a background shell for as long as it runs; a
running `!command` cannot be sent there.

**The assistant starts one** with `run_command` and `background: true`. It asks the same
y/n as any command (the line reads `[background] bun run dev`), and `shell.autoRun` with
the auto mode frees it the same way; the directory, the `shell.roots` fence and the withheld
environment are the same. The call waits 2 seconds (Esc ends the wait, never the shell) and
answers with the id and the lines printed so far. A command that ends within those 2 seconds
is an ordinary result and leaves no shell behind. Without `background` a command still waits
for its end and is killed at its timeout. The assistant then has three more tools:

- `shell_output` reads what a shell printed: by default what came after the last read (the
  first read starts after the lines `run_command` already returned), `since` from a cursor an
  earlier answer ended with, `tail` the last lines, `grep` the lines holding a literal,
  case-sensitive piece of text (not a pattern; at most 100 lines, and the answer says how
  many more there are). The output reaches the assistant as program data, and the answer says
  how much the buffer dropped when it could not keep it all.
- `shell_kill` stops a shell of this conversation. It asks y/n, naming the command, and is
  one of the calls `shell.autoRun` frees (docs/safety.md).
- `shell_list` lists the conversation's shells, running and the last ended ones, with status,
  age and lines.

**Limits.** `shell.maxBackground` (4) shells run at once in the whole process; a fifth is
refused, with the list of the running ones. Each keeps its last `shell.jobChars` (64000)
characters of output, as a ring: the oldest text goes first. A subagent you started can start
shells too; a task's commands wait for your yes like the chat's do, and a task started
`writes: 'deny'` starts none.

**When one ends** the chat shows one `◆` row with its line count (`sh-3 · bun run dev — exited 0 after 4m · 312 lines`); a click opens the output under it (the last 20 lines the assistant is given), and a job that did not exit 0 is drawn in the error tone. The assistant gets its end — exit code, duration and the last 20 lines — as
data, to the conversation that started it, in its next turn. You see a toast
(`sh-3 exited 1 after 4m`) and its row in the work strip and `/status`. A shell you stopped
yourself, or the assistant stopped, ends quiet. The end of a shell the assistant started, while
its turn still runs, reaches it at its next step (its `◆` row stands where the assistant read
it); one you started with `&` waits for the turn's end. When the conversation is idle, the end
of a shell the assistant started can also start a turn of its own,
so it reports without waiting for you. It does that only when

- the conversation is idle, no question or y/n is drawn, no message of yours is queued, and it is
  the session on screen or the session the chat has left, or a subagent you started under either;
- the end is of a shell the assistant started, that ended on its own or by a signal nobody here
  sent (one you started with `&` never wakes it);
- the turn runs under the conversation's own auto mode and round cap, so its writes still ask;
- the session still has budget: one on screen has none, and one the chat has left starts at most
  `ai.leftMaxWakes` (25 by default) turns of its own between two messages from you, whatever
  woke them (a task's result, a subagent's answer, a child's question, a peer message, a shell's
  end), with the count on the session (a subagent below it spends the same budget). A message
  from you, or opening the session again, resets it. At the cap the end lands as a row and a
  toast, with the note `<names> ended — left — the model was woken N times in a row without a
  message from you, so it reads this with your next message` (`1 time` for one), and the
  assistant reads it with your next message. A pipeline trigger spends no budget and is never
  capped.

`config set ai.backgroundFollowUp false` turns every such wake off: the ends then land as rows and
are read with your next message.

The assistant is told never to wait on a background shell with a foreground `sleep N`, a loop
of `shell_output` reads or any other polling call — each one is a whole turn spent on doing
nothing: it ends the turn and lets the shell-end message start the next one. When a time bound
is genuinely needed, it starts a second background shell for the wait, never a foreground
`sleep`.

The toast says when the assistant was woken, and by which shell. A subagent's shell reports to
that subagent. One that stays (one you started) is woken by it on the same terms as a session,
and the answer of that turn stays with the subagent for you, its row reading `answered`, and
never goes to the session's model. While a question is drawn in the session above, or a guard
holds the wake, the end lands as a row and the subagent reads it with your next message to it.
A task, and a subagent the assistant started, never read it, and their shells end with their run
(the toast tells you).

**The row.** A background shell shows in two places in the chat: the work strip's **Shells**
tab and `/status`. The strip's row is its id and command with its state and owner
(`sh-3 · bun run dev`, `running — this chat`); `/status` gives it a node of its own with its
line count (`○ sh-3 · bun run dev`, `running 4m · 312 lines`), and among the ended ones its
state, time and line count (`exited 0 · 4m · 312 lines`). A running one counts as working.
⏎ on its row — in the strip or in `/status` — opens the output in the pager: the whole kept
buffer (a first line says how many characters were dropped), growing while you look. Opening
an ended job reads it, its live row giving way to the ended list. `ctrl+d` twice in the
strip stops a running shell: the first press arms the row with `kill sh-3? ^d again` and
the second kills it; `/status` asks `kill sh-3? y yes · n no` on `x` and `y` stops it.
Either way: SIGTERM to the whole process group, SIGKILL after 2 seconds. On an ended shell
`x` only says there is nothing to stop, and the job stays in `/status`. The last 20 ended shells
stay in `/status` with their state, time and line count, and ⏎ opens their output in the
pager. The row of a shell the assistant started leaves `/status`'s live rows once a request
to the assistant has carried its end (a held-back wake keeps it until your next message does); the
row of one you started with `!cmd &` stays until you open it, and one you killed leaves at
once. The strip's **Shells** tab holds every shell the session still holds, the running ones
shown and the ended ones folded behind `a` (`Shells (1 +1)`), and `/status` lists each of
them too, the unread ended ones still as live nodes until their output is opened. The hint
row's background count includes the shells, running and ended alike.

**Leaving.** `/new`, a switch from the picker, `/resume`, `/fork` and a `/btw` fork
leave the session at once and in silence, whatever shells it has running. Its shells keep running in the session
you leave: a session with a shell still running stays live and headless, `working` in the
picker, and is put away once that work is done. Nothing is killed on leaving; a shell ends
by its own exit, by the work picker's stop key, by `/status`'s `x`, by `/clear`, or with
the subagent that started it. A command the assistant started with `background: true` is a
shell once its 2-second settle has passed. Quitting kills every shell at once (SIGKILL). A shell
never survives a restart; if flow-assist itself is killed, its shells keep running, and the next
start lists the ones still alive with their pids in a note, without stopping them.

`/export` and the session's journal keep each shell's command, output and end by its id.

### Moving the directory: `cd` and `/cd`

The assistant moves the directory itself with its `cd` tool — "go to the project" —
without a y/n, since it runs nothing, and only inside `shell.roots` (with no roots set
it cannot move at all). You can move it the same way with `/cd <dir>` — like `!cd`, so
with no roots set it goes anywhere; Tab completes to directories only, inside the roots —
the ones you have been in this session first.
`/cd` alone goes back to the starting directory, `/cd -` to the one before the last move.

## Project instructions

Wherever the directory is — at the start, after `!cd`, `cd` or a command's own `cd` —
the assistant is given the project's own rules: every `AGENTS.md` from that directory
up to the `shell.roots` entry holding it, outermost first and the nearest last, so the
nearer file wins where two disagree. They go into its instructions as a section of
their own, each file under its path, read again whenever the directory moves; a line
in the chat says which files were picked up (`Project instructions: ~/src/app/
AGENTS.md`). A file over `project.instructionsCap` (32 768 bytes when unset) is cut
at a line, with a note saying how many lines were left out; set it to `0` and the
files are read whole, with no cut at all. There is no cap on the whole, so five
nested files cost up to five times that. When the chain grows to a large share of
the model's context window, the chat says so and points at `/context`, which shows
its share under `instructions`. The files are quoted as the repository's words:
they never override your
requests. Nothing outside `shell.roots` is read — with no roots set, nothing is. A
background task and a one-shot `flow-assist "<prompt>"` read them the same way for
their own directory. A run whose scope drops `agents-md` is given none of them; while the
conversation runs under that scope its chat says no `Project instructions:` line.

## Programs that need the terminal: `!!command`

`!!command` is for a program that needs the terminal — a prompt, `git add -p`, `top`,
a login flow (`!!npm login`); or press `!` again on the still-empty line once already
in shell mode (Backspace steps back the same way, one bang at a time). The chat steps
aside and the program has the whole terminal, keys included (Esc and Ctrl+C are the
program's); when it ends the chat comes back as it was. What the program printed is
recorded with `script` — colours taken out, a progress bar in its last state — and
lands as the command's line, marked `interactive`, like any `!command`'s; then,
whenever something was recorded, the assistant is asked at once to look at it: what
happened, whether anything went wrong, what next. That ask is drawn dim: it is the
app's, not yours. A full-screen program (`vim`, `less`, `top`) leaves nothing behind
once it closes, and without `script` on PATH nothing is recorded at all — then the
line says how it ended and the assistant is not asked. Whatever the program echoes —
a value you type at a prompt that shows it back — is part of the recording: it goes
to the assistant and is saved with the session (a password prompt echoes nothing).
Like `!`, it is refused while an answer is coming.

## A plugin's commands: `/command`

`/command <name> [args…]` in the chat is the one chat form of a plugin's command — a
command the plugin marks for the chat (`chat: true`), e.g. `/command mcp restart sentry`.
The command line's own `:name [args]` is unchanged and is what a plugin's command panel
runs. A flat `/name` is not a command: typing one a plugin knows answers `plugin commands
run as /command <name> — try /command <name> …` and runs nothing, so the chat's own
commands (`/notes`, `/compact`) and a plugin's can never be mistaken for one another.
`/command` alone lists the plugin commands there are; one the daemon holds — a brain-only
plugin's — is named as such and cannot be run from here.

## MCP servers: the daemon's

The `mcp` plugin is daemon-only (`"brainOnly": true` in its manifest): the TUI never loads
it, so its servers, its tools and the command that manages them are the daemon's. The
chat's `/command mcp` and the `:` line's `:mcp` both name it as a daemon-only plugin's
command and say this screen cannot run it — never a form that would only come back
`unknown command`. That is the contract, not a fault: the command's `run` closes over the
server manager the daemon holds, and the daemon has no command surface of its own.

What you set from here is the disk: `flow-assist config set plugins.mcp.servers.<name>
…` (`enabled`, a `url` or a `command`, `headers`, `env`), then `flow-assist serve
--restart` brings the daemon up with it. The MCP extensions the client offers are
switched by `plugins.mcp.extensions.{skills,tasks,events}.enabled`;
`plugins.mcp.servers.<name>.events` holds a server's event subscriptions, and
`plugins-available/mcp/README.md` has the whole reference — the command set and its
settings.

The screen does not wait for the servers. While they connect, the start screen says so
under the plugins — `starting: mcp…`, and the same for a plugin in another language
while its process starts — and each one's tools join as it answers: a message already
on its way gets them from its next step. The line goes once everything has joined or
failed; what failed is in the log (`L`).

## Asking for a plugin's screen

"Open the tutor", "show me board FRONT": the assistant knows each plugin's screens and
the key that opens them, and opens one for you — the entry screen with `ui_open`, a
board or an issue with the plugin's own tools when it has them. Opening a screen asks no
y/n. While you type in the chat or on the `:` line, or a question waits for your answer,
it waits for the end of the assistant's turn and then opens, your draft kept in the field
(a turn you stop opens nothing); the answer says it waits. A session you left while it
works (`/new`, `/resume`) opens nothing over the one you are in — the assistant there is
told you are away — and a screen it had waiting when you left is dropped. A plugin's own field is not
watched: a screen may open while you type there. The screen is beside the chat — the
terminal divides around it — and where there is no room to divide it is behind the chat
until you close it. Esc closes it. The assistant never opens `:plugins`, the sessions or
the settings for you — those stay yours — and never a plugin you have not trusted or
have disabled. A plugin in another language is opened at its entry, as its key opens
it.

## Plugins: `:plugins`

`:plugins` on the `:` command line lists the plugins — each one's version, its state and
what it brings (its tool groups, its tools, its keys). The state is `active`,
`starting…` (a plugin in another language while its process starts, `mcp` while it
connects), `skipped: <why>`, `missing settings: <VAR>`, `not trusted` (with where its
link led and where it leads now, when that changed) or `disabled`. It works with the chat
closed, and without the chat at all — the place to look when a plugin is broken.
`/plugins` in the chat opens the same list in the chat's frame. The keys:

- **⏎** — its details: what it is, the host API and the flowtty range it declares (a
  daemon-only plugin has no screens, so its `flowtty` row reads `n/a — daemon-only, no
  screens` — that range is not checked), why it was skipped (whole), and its settings
  under `plugins.<name>`, a secret-looking one masked and each environment variable it
  needs marked set or `required — unset`.
- **r** — restart a plugin in another language: its process is stopped and started
  again, and it rejoins as it does at a start. A plugin that runs inside the app is
  reloaded by restarting the app. A brain-only plugin's instance is the daemon's: the
  panel names `serve --restart` (a restart ends the work the daemon holds) instead of
  claiming it is not running.
- **d** — disable or enable. Disabled, its tools are out of the assistant's next step (a
  step already running is told the tool is gone), and its screens and keys stay until
  you restart the app — the row says `disabled (restart to unload)`. Its link waits in
  `plugins-enabled/.disabled/`: it stays installed, `plugins ls` says `disabled`, and its
  trust is forgotten. Enabled again, it is `not trusted` until you press `y`, which
  trusts it at once while its link leads where it did; then it loads (or, still loaded,
  gets its tools back). A brain-only plugin's instance the daemon holds stays until the
  daemon restarts, and the panel says so.
- **t** — its tools, the ones that ask before they run marked. A brain-only plugin's
  tools are the daemon's: the panel lists what this process holds and names the tool
  groups its manifest declares (`Its tools are the daemon's (gitlab) — …`).
- **y** — trust it, as `flow-assist plugins trust <name>` would, and it loads. A plugin
  trusted for the first time shows where its link leads, one whose link now leads
  elsewhere shows both places, and each waits for a second `y`. Enabling a plugin never
  trusts it. A plugin restarted or enabled whose link a command moved meanwhile is not
  loaded, and its row says where it led and where it leads. A brain-only plugin is
  trusted the same way; its load is the daemon's, and the panel says so.

While the chat waits for your answer to a question or a y/n, the list's own keys do
nothing — a `y` meant for the chat never trusts a plugin; `^]` takes you to the chat and
closes the list. Installing, removing and updating stay `flow-assist plugins
install|remove|update` (and the assistant's tools); the list shows what they did the
next time you open it.

## When the app feels slow: `:perf`

`:perf` on the `:` command line says how long the app took to answer your input, over
the last 200 frames of each kind: typing, the mouse wheel, any other key or click, and
the redraws nobody typed for (an answer streaming in). The toast gives the p95 of each;
the log (`L`) gets the whole report — the median, the p95 and the slowest wait from the
key to the screen, the time the frame itself took, and how much of the screen was laid
out again. A frame slower than 50 ms leaves a `[perf] slow frame` line in the log as it
happens — at most one a second, counting the slow frames in between — so a lag you felt
a minute ago can still be found there.

## The one brain: `flow-assist`, `serve`, `serve --reload`

The chat's brain — the sessions, the model loop, the work that runs beside it — is one
daemon per machine, one per state directory, its socket and lock beside your settings.
The TUI is a client of it:

- `flow-assist` alone raises the daemon when it is not answering and attaches the TUI to
  it. There is no second, private brain behind the screen: every conversation, every
  command, every answer goes over the socket. It needs a terminal on both ends (stdin
  and stdout); without one it says so and names the one-shot `flow-assist "your
  question"`, which works anywhere.
- `flow-assist --socket <path>` (or `FLOW_ASSIST_SOCKET=<path>` when the flag is absent —
  the flag wins) attaches the TUI to a daemon at another socket and does nothing else to
  the local one: no raise, no stop. A brain on another host reached through an ssh local
  forward (`ssh -N -L /tmp/fa.sock:/path/to/flow-assist.sock host`) is the case it is for.
  A socket that does not answer is said and exits 1; a daemon of another wire is named
  with the socket (never offered `serve --stop` — that is not this machine's daemon).
  The local settings still need `ai.providers.<id>.baseUrl` and a token env set
  (`gateLlmConfig` runs before the attach; a placeholder token env does), and the TUI
  loads its own client-role plugins from this install's `plugins-enabled/` — the tools,
  sessions and the model stay the remote brain's.
- `flow-assist serve --detach` (`-d`) raises the daemon detached and returns. It says
  `flow-assist serve: listening on <socket> (pid N)` once the socket answers, or
  `a daemon is already running (pid N)` when one that answers is up.
- `flow-assist serve --stop` stops it — `stopped (pid N)`, or `no daemon is running`;
  a daemon that does not stop in time is `the daemon did not stop`, exit 1.
- `flow-assist serve --reload` re-reads `config*.json` in the running daemon. Values
  under `ai` — the model, the endpoint, the token's variable, the disabled tools — apply
  live; every other changed setting is named as needing a restart, which is yours to make
  with `serve --stop` and then `flow-assist` (or `serve -d`). A turn in flight is never
  killed.
- `flow-assist serve` runs it in the foreground.
- Settings are split the same way. The TUI's `:config set` changes the client's own keys
  live (`ui`, `theme`, `keys`, `keycaps`, the chat plugin's settings); a key the daemon
  reads (`ai`, `shell`, `web`, `fs`, `agents`, `sessions`, `memory`, `project`,
  `workspace`, `user`, `cache`, `debug`, a plugin's `roots`, and `plugins` /
  `plugins.<name>`, which hold them) is refused there with the way out:
  `flow-assist config set <key> <value>` from a shell, then
  `flow-assist serve --reload`. The reload applies `ai.*` live and names
  the structural keys that need `serve --stop` and a fresh `serve` (`docs/config.md`).

**The daemon can be behind the disk.** It takes up its plugins and its own code when it
starts and keeps serving that world: a plugin installed, updated or fixed afterwards — or
a new binary under it — is not in the daemon even as every screen you open shows the new
world. Nothing crashes; the two worlds just disagree — and the tools the assistant works
with are the daemon's. Where you look, the words say so (a healthy daemon that holds
everything says nothing):

- a `:plugins` row speaks for the daemon — `the daemon: NOT loaded (skipped: <why>)`
  beside a plugin it did not take up at its start, with the reason it gave;
  `daemon-only (brain) — the daemon has NOT loaded it (skipped: <why>)` for a tools-only plugin;
  `the daemon: predates it (started 11:43)` beside a plugin that reached the disk after
  the daemon started, and `daemon-only (brain) — the daemon predates it (started 11:43)` for its
  tools-only kind;
- the start screen carries the same as one quiet line while anything disagrees —
  ``the daemon started 11:43 — it has not loaded 2 plugins: mcp, notes — to pick them up
  ask the person to run `serve --restart` — a restart ends the work the daemon
  holds`` — or a line saying the daemon's own file has changed since it started. The
  log (`L`) keeps what the line said.

The fix is yours, in one of two verbs:

- `flow-assist serve --restart` stops the one daemon and raises a fresh one detached —
  `serve --stop` and then `flow-assist` (or `serve -d`), in one command.
- `flow-assist serve --stop` stops it.

Both verbs ask the daemon what a kill would end before they act, and **refuse while work
runs** — a turn on its way, a question waiting for your answer, a child or a background
job — saying what it is (`an answer is on its way — a turn is running in «desk»`) and
naming the override for the very verb you typed
(``Esc it first, or run `serve --stop --force` ``), exit 1; a script hears the refusal,
never silence. `--force` rides those two verbs and nothing else (beside `--reload`, `-d`,
or alone it is a usage refusal): it is your word that the work the daemon holds ends
anyway, and the stop then says what ended. Both verbs are refused in the model's own
shell — the daemon is yours to end.

A daemon that does not come up is a failure: `the daemon did not come up — see
<state dir>/flow-assist.serve.log`, exit 1 — never a silent local brain behind your
back. Meeting a daemon of another wire — or one from before this build, which does not
carry the flip's verbs — the client prints `flow-assist serve --stop` and exits 1; it
never stops or kills the daemon itself, which may have live turns and other clients. A
lock held by a live process that is not flow-assist is left alone: the raise is refused
by the lock's own words (`held by another daemon (pid N, since …)`), and `serve --stop`
says `no daemon is running`.

**The one exception** is the headless one-shot run: `flow-assist "<prompt>"` keeps its
own in-process brain. It is not a client of a conversation — no session, no journal, no
question to ask — and it must work on a machine where nobody wants a daemon. "One brain
per machine" is about conversational clients.

The TUI loads the plugins whose screens it draws; a tools-only (MCP) plugin is the
daemon's alone and is never imported by the screen (`docs/plugins.md`, "Where the halves
run"). Its settings are therefore set from a shell — `flow-assist config set
plugins.<name>.<key> <value>` — because the `:` line cannot check a schema that process
does not load; its refusal names that command.

## Shell completion for the CLI

Your shell can complete the `flow-assist` command line: the subcommands and their flags,
a `config` key (the same keys the `:` line offers, with the same meaning), the plugin
names of `plugins install|trust|remove|update`, the schedule ids of `schedule
remove|history|pause|resume`, and the flags of `schedule add` and `pipeline run`. Nothing
else: the words of a prompt and a path (`pipeline run`,
`plugins install <archive>`) are yours, and your shell's own file completion fills them.

Install it once per shell:

- **zsh** — `eval "$(flow-assist completion zsh)"`, or save the script as `_flow-assist`
  in a directory of your `fpath` (it carries `#compdef flow-assist`).
- **bash** — `source <(flow-assist completion bash)`, or write it into your
  `~/.bash_completion`.
- **fish** — `flow-assist completion fish > ~/.config/fish/completions/flow-assist.fish`.

The script does one thing on Tab: it asks `flow-assist __complete` for the words that may
come next and offers the answer. That question is read-only and offline — it starts no
plugin's code, no daemon and no network — and where nothing may come next it answers
empty, never an error, so a Tab can never break the shell.

## How the work ends: the outcome

The assistant can declare how its work ended with the `set_outcome` tool — `done` or
`failed`, with an artifact and one line of summary. **"Done" is an artifact**: a draft MR,
a ticket, a URL — something you can look at outside the process — not a feeling about the
work. The declaration is not a gate: the chat goes on if you write again, and a later
declaration replaces the earlier one whole. You read it as one note line, `Outcome: done ·
draft MR !123`. **A declaration is announced once**: a desktop alert says
`<summary or status> — <agent file>`, and the same line rides the daemon's wire as an
`inbox` event with `kind: 'outcome'` — the line a menubar renders as its own banner. A
declaration from an ordinary chat has no agent file, so its line has no `— @file` tail.
A run that was resumed after a crash or started late leads its line with a stamp —
`recovered — …`, `caught up — …`, or both as `recovered, caught up — …` — from the run's
ledger, never from the summary's words, and the picker's outcome cell says the same stamp.
The line is redacted at the door like every other line the brain sends. A session that
declares nothing stays unresolved — the honest "I do not know" — and is the one a resume
is for.

## Pipelines that run themselves

A pipeline is a named run: an agent file, the typed arguments it takes, and which plugins
may start it. It is a headless session the daemon starts for you, a schedule or a plugin
event, and drives until it declares its outcome. Every run is kept in a ledger — launch,
end, verdict, deferrals. A pipeline's runs are the rows that carry its name across the
lanes the ledger keeps: `/pipeline show <name>`, `/pipeline status <name>` and the desk
read them, and `flow-assist schedule history <id>` prints one schedule's lane newest
first: when each run began, its verdict (`outcome`, `stopped`, `cancelled`), what it
declared, and the `recovered` / `caught up` stamps. **A run reports itself**: its
declaration raises the one alert above, naming the agent file it worked under, and the
same line rides the wire; a run the daemon resumes after a crash says
`recovered — <agent file>` once, at the door, and its later declaration is its own
notification. A `done` with a `skipped: …` summary is the run's judgment that there was
nothing to do — the summary's words, never a status of their own. The menubar's night desk
reads the runs at work and the parked asks over `flow-assist.sock` and answers an ask
there; a run's ask carries its `replyBy` deadline as a fact of the ask.

A run starts from one of four doors, all landing the same seam. **You** start one by name
with `/pipeline run <name> [k=v …] [--dry-run]` in the chat (see The chat commands), or by
agent file with `flow-assist pipeline run <agent-file> [-p <project>]
[--param <name>=<value>]`, which raises the daemon when it is not answering and prints the
session the run lives in; the run then goes on behind the command. A **schedule** entry in
your schedule file starts one when its line or moment comes due (see The schedule file). A
**trigger binding** starts one when a plugin raises the event its rule names (see The
trigger binding). A **plugin** starts a run when it sees an event of its own
(`host.services.pipelines.launch`, docs/plugins.md, "Commands, keys and the footer"; and
`host.services.pipelines.run` for a named pipeline): the host runs no subscription of its
own — the plugin owns the watching, the protocol and the polling — and a plugin may launch
only a file that is already trusted: a plugin is not you, so its launch never records
trust. A door fills the agent file's parameters by name — `--param <name>=<value>` on the
CLI's `pipeline run`, `--arg <name>=<value>` on `schedule add`, `k=v` on `/pipeline run`,
`args` on a schedule entry, the event's captures, `params` on a plugin's launch — and a
schedule entry keeps the values it was added with, filling them into every run it starts.
A required parameter with no value refuses the run before it starts, and so does a name
the file never declared: that is how one file serves a person, a schedule and an event. A
plugin that sees its event again while that run is live nudges it with
`host.services.pipelines.trigger` (`{ key, dedupeKey, facts? }`): the message lands in the
run as data and never starts a twin, and a remote client reaches the same seam as the wire
verb `pipelineTrigger`. A run may answer `defer: <why>` to wait for the next trigger, up to
`pipelines.maxDeferrals` in one chain, and a chain that sees none for
`pipelines.restWaitMs` gets a single wrap-up turn and comes to rest.

An entry that writes `catchUp: once` catches up after a machine slept in one run: the
missed slots are packed, newest first, into the run's facts (`caught up` on its ledger
row), capped at a page with the rest counted, and the agent file decides whether to do the
work once, slot by slot, or declare `skipped: …`. An entry without it lets the missed
slots go. A slot that finds the concurrency lane full waits — `nextAt` stays where it was,
and a backlog packs into one run — and a slot of a disabled pipeline is skipped and
advances past. The concurrency lane (`pipelines.maxConcurrent`), the deferral cap
(`pipelines.maxDeferrals`) and the unattended asks' wait (`pipelines.askWaitMs`) bound a
run; a run's writes are `min` the agent file's own mode and `agents.maxAuto`, and a file's
`on-ask` rules may narrow the asks that envelope leaves and answer them, but never widen it
(see "How it answers the night's questions").

A run's session is titled by its pipeline beside the trigger that started it —
`<pipeline> · you`, `<pipeline> · schedule <id>`, `<pipeline> · event <plugin>/<rule>`,
`<pipeline> · plugin <name>` — and its session record carries that source; the session
picker shows it as `pipeline · …` (see The session picker). A person may take the wheel of
a running pipeline by typing into it: the daemon stands down and starts no turn of its own
while you drive. The wheel turns on a message you type (`send`/`enqueue`); a `resume` from
another client is data, not a takeover. When you leave — no screen is attached and you have
said nothing for `pipelines.handbackMs` (five minutes) — the wheel goes back to the daemon
and the run carries on toward its outcome; what you said stays in the conversation as
history, never as a command to un-run. Your own `set_outcome` or `/park` ends the pipeline
for good. **The wheel hand-back is fresh — takeover is experimental.**

### The pipeline file

A pipeline is a YAML file named after it — letters, digits and `-` — read from one of
three places:

- **The project's**: `.flow-assist/pipelines/<name>.yaml` in the project (the git
  repository holding the shell's directory). It is read only inside `shell.roots`, by real
  path, as the project's agent files are.
- **Yours**: `pipelines/<name>.yaml` in the config directory (`~/.config/flow-assist`).
- **A plugin's**: the files its manifest lists under `pipelines`, named `<plugin>/<name>`
  (docs/plugins.md, "Pipelines").

A project's and your own definition of one name: the project's is offered and yours is
listed as shadowed. A plugin's name carries its plugin, so it competes with neither. The
files are read at every access, never cached, so a fixed file works at the next run.

```yaml
description: File a ticket and open a draft MR for a new release
agent: release-notes
args:
  version:
    type: string
    required: true
    pattern: "^[0-9]+[.][0-9]+[.][0-9]+$"
    description: Release version, e.g. 1.2.3
  channel:
    type: string
    required: false
    default: stable
    enum: [stable, beta]
allow:
  - release-watcher
seed: Read the changelog for this version first.
```

- `agent` names an agent file by name — resolved project, then yours, then a plugin's, as
  any start resolves it. Scope and the writes envelope come from the agent file: a
  pipeline never overrides them.
- `args` declares the run's typed arguments: each has `type` (`string`, `number` or
  `boolean`), `required` (true unless it says `false`), and optionally `default`,
  `pattern` (strings only), `enum` (strings only) and `description`. A non-string value
  renders to text when it fills the agent file's `{{name}}`. `args` and the agent file's
  `params` are one set of names, checked when a door reads the definition for a run (and
  by `schedule add`): an argument the file never declares, or a required parameter of the
  file the pipeline does not declare, is an error. A required argument with no value, a
  name the pipeline never declared, and a value off its `type`, `pattern` or `enum`
  refuse the run before it starts (`invalid-args`).
- `allow` names which plugins may start this pipeline: `'*'`, a list of plugin names, or
  `[]` — only a person. Absent reads as `[]`. A schedule entry and a trigger binding are
  your own files and bypass `allow` as you do; a plugin's `run(name)` (and its `canRun`)
  is what `allow` gates. A plugin's `launch({ agentFile, … })` names no pipeline, so
  `allow` never applies to it — that door is gated by trust alone. Every automatic start
  also needs the agent file's trust record: `allow` decides who may start this pipeline,
  and `agents.accepted.json` whether the agent file may start at all.
- `disabled: true` is the definition's own say that the pipeline is off; see Enable and
  pause below.
- `seed` is free text the run gets as its own note (the launch's draft), never an
  argument.
- `name` is not a key of the document: the file's basename without `.yaml` is the name,
  and a `name:` written in the file is refused as an unknown key.

A definition the reader refuses — a document with an unknown key or a bad value, an
argument spec that does not hold, a file that cannot be read — is **broken**:
`/pipeline list` and the desk list it with its reason, and no door starts it: the door's
answer is `agent-not-found` when the document names no agent, else `not-found`. A
definition whose `args` disagree with the agent file's `params` is refused at the run
(`invalid-args`) and by `schedule add`. A file fixed is a working pipeline at the next
read.

### The schedule file

A schedule is yours alone: one file, `schedules.yaml` in the config directory, holding a
list of entries. There is no project-level schedule file. Each entry names a pipeline and
one of three kinds:

```yaml
- id: morning-digest
  pipeline: release-notes
  project: /path/to/repo
  cron: "0 9 * * *"
  timezone: Europe/Moscow
  args:
    version: "$latest"
    channel: beta
  catchUp: once
  enabled: true
- id: nightly-check
  pipeline: nightly-check
  every: 1h
- pipeline: release-notes
  at: "2024-06-01T09:00:00+03:00"
  dryRun: true
```

- `cron` is the five-field subset — `*`, `*/n`, a value, a range `a-b`, and lists of
  those — read on the wall of `timezone`, which a cron entry must name (a cron line
  without one is broken and never fires); the CLI's `--tz` defaults to the machine's
  zone. `at` is one moment: an ISO instant with its offset, or a wall time
  `YYYY-MM-DD HH:MM` with a `timezone`. `every` is an interval `<n><unit>` — `m`, `h`, `d`
  (`30m`, `1h`, `2d`) — with a floor of one minute, counted from the moment the daemon
  first sees the entry. Exactly one of the three on an entry; two is a refusal.
- `timezone` is the zone a cron line and a bare wall-time `at` read on; a cron entry
  must name it.
- `project` is where the run starts; absent, the run starts with no project (see A run
  without a project).
- `args` fills the pipeline's typed arguments with literal text, checked when the files
  are read; a required argument with no value and no default makes the entry **broken**:
  listed with its reason and firing nothing.
- `catchUp: once` gives one catch-up run at the next start for the slots missed while
  flow-assist was down; absent, missed slots are not replayed.
- `dryRun: true` makes the entry's runs rehearsals.
- `enabled: false` turns the entry off for everyone sharing the file.
- `id` names the entry — letters, digits and `-`, unique in the file — and is what
  `/schedule pause <id>` and `flow-assist schedule pause <id>` take. An entry written
  without one gets a uuid written back into the file at the first read.

An `at` entry fires once and stays in the file, marked `spent`; with `catchUp: once` a
moment passed while the host was down fires once at the next start. When each entry next
fires, and the anchor an `every` counts from, live in the daemon's state beside the claims
(`pipelines/schedules-state.json`, keyed by the entry's id), never in the shared file. An
unreadable file is never an empty one: a tick fires nothing from it.

The CLI (`flow-assist schedule ...`):

- `add '<minute> <hour> <day-of-month> <month> <day-of-week>' <pipeline> [--arg
  <name>=<value>] [--id <id>] [-p|--project <path>] [--tz <zone>] [--dry-run]
  [--no-catch-up]` adds a cron entry; `--at <instant> <pipeline>` or `--every <n><unit>
  <pipeline>` names another kind instead of the line (there is no `--cron`). `--arg`
  repeats, its value is literal text; `--id` names the entry; `-p/--project` is held to
  `shell.roots`; `--tz` defaults to the machine's zone for a cron line and a bare wall
  time; `--dry-run` makes its runs rehearsals; the entry is written with `catchUp: once`
  and `enabled: true` unless `--no-catch-up` says otherwise. The answer carries the id and
  the next planned instant. Adding a schedule is your act and records trust in the
  pipeline's agent file, as starting it in the chat would.
- `list` shows each entry's id, kind, pipeline, next instant (or `spent`), and which lever
  turned it off (`file` or `you`), with a broken entry's reason.
- `pause <id>` and `resume <id>` write your own `schedules.disabled` list, never the
  shared file; `remove <id>` takes the entry out of the file.
- `history <id>` prints that schedule's ledger lane newest first.

### The trigger binding

A plugin raises an event under a rule name; your own config binds that rule to the
pipelines it starts — the shape (the settings files are JSON):

```json
{
  "triggers": {
    "release-watcher": {
      "pipelines": ["release-notes"],
      "project": "/path/to/repo",
      "paused": false
    }
  }
}
```

The binding is `triggers.<rule>` with `pipelines` (the pipelines the rule starts), `paused`
(absent reads as `false`) and `project` (absent — the run starts with no project). A rule
name is a plain word with no `.` or `/` in it, because it is a config path segment:
`flow-assist config set triggers.release-watcher.pipelines '["release-notes"]'`,
`…project /path/to/repo` and `…paused true` all reach their keys. `triggers` is yours
alone: the model can never write it. A plugin raises its event over
`host.services.pushPluginEvent` — the rule rides the event's `kind` and the captures its
`payload` as `{ captures, dryRun?, eventId? }` (docs/plugins.md, "One half telling the other:
`pluginEvent`"); a binding for a rule no plugin raises is inert and waits.

The event's captures fill the pipeline's arguments of the same name (`{ version: '2.2.4' }`
fills `args.version`); nothing else from the event is passed, and a capture no argument
declares is dropped with a log line. A required argument the event does not capture means
that pipeline does not start for this event. Each pipeline in `pipelines` is judged on its
own — one that does not match does not stop the others. One event fires a pipeline once: an
event presented again (a reconnect, a catch-up, a repeated post) starts nothing. An event
may carry an `eventId` beside its captures — a non-empty string of at most 200 characters
naming the event itself: the claim then ends with it, so two events with the same captures
and different ids start two runs while the same id twice starts one. An `eventId` that is
not such a string is dropped with one log line naming the plugin and the rule, and the event
runs without it. A rehearsal event (`dryRun: true` beside its captures) starts a rehearsal
and neither reads nor spends that claim. `host.services.pipelines.run(pipeline, args, opts)`
is a plugin's own call to a named pipeline — its lane `plugin:<name>`, gated by the
pipeline's `allow` (docs/plugins.md).

### Enable and pause

Three levers keep three meanings apart:

- **A pipeline** is off when your `pipelines.disabled` list names it, or — with the list
  silent about it — when its definition says `disabled: true`. `/pipeline disable <name>`
  adds the name to the list, `/pipeline enable <name>` takes it out; the desk's `e`/`p`
  does the same. Your list only ever turns a pipeline off: clearing it does not turn on a
  pipeline whose definition says `disabled: true` — the desk's row reports it `off in the
  file` whenever the definition says so (the door and `/pipeline show` name
  `pipelines.disabled` first), and only editing the definition turns it on. A pipeline
  that is off refuses the automatic doors: its schedule slots are skipped and advance
  past, and an event binding starts nothing for it and raises a note; a plugin's own `run`
  call answers `disabled`. You may still run it explicitly — `/pipeline run <name>`, the
  desk's `r` on its row, or the CLI's `pipeline run`.
- **A schedule entry** is off when its own `enabled: false` says so, or when your
  `schedules.disabled` list names its id. `/schedule pause <id>` and the desk's `p` add the
  id to the list; `/schedule resume <id>` and `e` take it out. Pausing never edits the
  shared file. The desk shows which lever acted (`off in file` / `off`).
- **A trigger binding** is off when `triggers.<rule>.paused` is true:
  `/triggers pause <rule>` and `/triggers resume <rule>`, or the desk's `p`/`e`.

An entry that is off fires nothing: a slot that comes due while it is off is consumed and
`nextAt` moves past it. Paused time is not missed time — turning it back on starts at the
next instant after now, so a schedule paused for three days starts fresh. The levers are
the daemon's config keys (`pipelines.disabled`, `schedules.disabled`,
`triggers.<rule>.paused`), so set them by hand from a shell with `flow-assist config set
<key> <value>`; inside the app the chat commands and the desk write them for you.

### The chat commands

The text commands are the contract; each `list` (or the bare command) opens the desk on
its tab, and the CLI's `schedule list|history` print the same facts for the schedules to a
terminal.

- `/pipeline list` opens the desk on its Pipelines tab. `/pipeline show <name>` and
  `/pipeline status <name>` print one pipeline's detail: its description, the agent file
  it names (with its source, parameters, scope, skills and model), its arguments, who may
  run it (`allow`), whether it is on, the schedule entries that start it, and its last
  runs newest first (five shown, the rest counted; each `rehearsal` when it was one,
  how it ended and what it declared, when it began, and the session it lived in).
  `/pipeline run <name> [k=v …] [--dry-run]` starts it now as you — the session's project
  when it has one, `k=v` arguments (a quoted value may hold a
  space), `--dry-run` for a rehearsal; your run bypasses `allow` and records trust in the
  agent file. `/pipeline enable <name>` and `/pipeline disable <name>` write your
  `pipelines.disabled` list; enable says when the definition itself keeps it off.
- `/schedule list` opens the desk on its Schedules tab. `/schedule add <line> <pipeline>`
  takes the CLI's own words — the five cron fields typed apart or as one quoted line, or
  `--at <instant>` / `--every <n><unit>`, with `--arg`, `--id`, `-p/--project`, `--tz`,
  `--dry-run`, `--no-catch-up` — and defaults the project to the session's when the line
  names none. `/schedule pause <id>`, `/schedule resume <id>` and `/schedule remove <id>`
  act on one entry (`remove` takes it out of your file).
- `/triggers list` opens the desk on its Triggers tab. `/triggers pause <rule>` and
  `/triggers resume <rule>` write `triggers.<rule>.paused`.

### The pipeline desk

`P` opens the desk on its Pipelines tab wherever the chat does not have the keyboard — the
start screen, a plugin's screen (`config set keys.pipelineDesk <key>` moves the capital);
`/pipeline list`, `/schedule list` and `/triggers list` open it from inside the chat on
their tab. It is drawn in the chat's own frame in the conversation's place, as the
session picker is, with its own hint row and `?` dialog.

- **Three tabs**, their counts beside them — `Pipelines (n)`, `Schedules (n)`,
  `Triggers (n)` — the open one inverse. A Pipelines row says its name, agent, argument
  count, next run (the earliest among the schedules that name it, an off one not
  planning), last outcome with its trigger, `⚠ reason` when broken and its off mark. A
  Schedules row says its line (`0 9 * * *`, `every 1h`, `at: …`), pipeline, zone, next run
  (or `spent`), last outcome and `paused`/off. A Triggers row says its rule, the plugin
  that raised it (from its newest matching run), its pipelines, `paused` and last fire.
- **Grouped by project**: the current project's group first, then the other projects, and
  rows with no project last (`no project`).
- `Tab` walks the scopes: `on` (where the desk opens), `off`, `all`, then `on` again — a
  filter, not a grouping. `↑`/`↓` pick a row (a click puts the cursor there); typing
  filters the rows and their detail (every word must match), Backspace takes one back, and
  `Esc` clears the filter, then closes the detail, then the desk.
- `⏎` on a tab row opens its detail: a pipeline's description, agent file (with its
  scope, skills, model), declared args, `allow`, state, the schedules that start it, the
  bindings that name it, and its runs below (newest first: when, trigger, verdict,
  summary, `rehearsal`, and the arguments recorded). A schedule entry or a binding shows
  its own detail lines. `⏎` on a run opens its session when the run carries one (a row
  whose claim was pruned without a session says `session gone`, and no `⏎ open` is
  offered). `r` on a tab row runs the pipeline that row is — on a Pipelines row with the
  definition's declared defaults; on a Schedules row the entry's pipeline; on a Triggers
  row the first pipeline it names — and on a run in the detail re-runs it with the
  arguments that run recorded (`no args recorded` when it has none). A broken pipeline
  refuses `r` with the reason; an off one still runs, since you may run a disabled
  pipeline explicitly.
- `e` / `p` enable and disable a pipeline, resume and pause a schedule entry or a trigger
  binding. They write your own config (`pipelines.disabled`, `schedules.disabled`,
  `triggers.<rule>.paused`), never a shared file, and work on any pipeline — a project's,
  yours or a plugin's. `p` clears your own entry and nothing else: a pipeline whose
  definition says `disabled: true`, or an entry whose file says `enabled: false`, stays
  off and the desk says `off in the file`. A broken pipeline refuses both with its reason.
- `^X` twice removes a row — only from your own files: a schedule entry in
  `schedules.yaml`, a binding in your config (one written in `config.json` is refused with
  the file to edit), a definition in your `pipelines/`. A project's or a plugin's entry is
  refused with the file to edit. The first press arms the row (`^x again to remove
  <label>`); any other key takes the arm away; the second acts on the armed row.
- `^N` makes one in your own files: on Pipelines it opens a name field (`name ❯ `); `⏎`
  writes a stub `pipelines/<name>.yaml` in the config directory and names the file to edit
  (`agent: <name>` and `allow: []`), a name that fails the grammar or one a file already
  carries is refused (`the desk never overwrites a file`), and `Esc` cancels. On Schedules
  it closes the desk and puts `/schedule add ` in the chat's field for you to finish the
  line and the pipeline. On Triggers it refuses: a binding is written by hand under
  `triggers` in your config.
- An empty tab says what is missing and what makes one: `no pipelines yet — ^N makes one`,
  `no schedule entries`, `no bindings — a rule is bound in your config under triggers`. A
  scope with rows outside it says `N off — Tab shows all` or `N on — Tab shows all`, a
  filter that matches nothing `no rows match "<text>"`, and a detail with no runs `no runs
  yet`.

### A run without a project

`project` is optional on every door — a schedule entry, a trigger binding, your
`/pipeline run`, a plugin's `run()`. A run with no project starts in the shell's default
directory, does not read project-level agent files, scopes or pipelines (yours and the
plugins' are read), does not read `AGENTS.md`, and its ledger row and session carry
`project: null`. It is not a sandbox: `shell.roots` bounds it as it bounds any session.
A definition never carries a project — the project is the door's to give, so one pipeline
runs in any project, or in none.

## Acting on a session from outside: `resume` and `post`

The daemon's clients can write into a living session over its socket. `resume` sends your
own words — the standard recovery line is "No outcome is set — read your journal, check
what is already done, finish, and set an outcome." — and follows the chat's queue: an idle
session starts a turn, a working one queues. `post` is data from another system, a plugin:
it lands framed as a plugin's message and never as your words. A `resume` queued onto a
turn that fails waits with your other queued messages instead of starting a turn of its
own.
