# mcp

The tools of MCP servers, as the assistant's tools.

    plugins install mcp
    config set plugins.mcp.servers.webstorm.url http://127.0.0.1:64542/stream
    config set plugins.mcp.servers.rustrover.url http://127.0.0.1:64522/stream

A server that is a command instead of a URL — Safari's, say, which is a program on
every Mac with Safari 27:

    config set plugins.mcp.servers.safari.command /usr/bin/safaridriver
    config set plugins.mcp.servers.safari.args '["--mcp"]'

Restart the assistant: the servers are asked for their tools at start, in the
background — the screen is drawn at once, the start screen says `starting: mcp…` until
every server has answered or failed, and each server's tools join as it answers (a
message already on its way gets them from its next step). The log (`L`) says what each
one answered — `webstorm: WebStorm 2026.2, 23 tools, 2025-06-18`, `safari: Safari 1.0.0,
17 tools, 2025-06-18`, or why it did not. A modern server's line names the version it
settled on and the extensions both sides speak: `webstorm: WebStorm 2026.2, 23 tools,
2026-07-28, skills 3 · tasks · events (beta)`. A one-shot prompt (`flow-assist "…"`)
waits for them before it asks the model.

## A server that is not there

A server that does not answer at start — a gateway that said 502 at that moment, an IDE
not open yet — is tried again in the background: after 5 s, 15 s and 60 s, then every
5 minutes, until it answers. So is one that drops later: a call whose connection is
refused or reset, a gateway's 502, 503 or 504, a process that exits. Its tools are not offered while it is gone, and when it
answers they join at once — a message already on its way gets them from its next
step, no restart — and the chat says so: `[mcp] tracker connected — 12 tools`. A call with no answer within `timeoutMs`, another 5xx or
a 404 is that call's error — a slow search takes no other tool away — unless the
server, asked at once whether it is there (MCP's `ping`, or `server/discover` on a
modern connection), does not answer either: then it has dropped. A 404 to the ping too
is a session the server has forgotten (sessions expire): a new one is started and the
call is made again, once — on a legacy connection only, since a modern one has no
session ("Two MCP eras" below). A call the assistant
makes to a server that dropped meanwhile is answered `<name> is not connected —
retrying in N s`.

A 401 or a 403 is not tried again: that is the token, not the network, and trying again
would only be refused again. The reason says so; fix the token, then restart it (the
command is `:mcp restart <name>` on the command line, `/command mcp restart <name>` in a
host where the plugin loads on the person's side).

## Two MCP eras

The client speaks both MCP protocol eras and settles on the one its server speaks.

- **Modern (`2026-07-28`)** — the client probes with `server/discover` first: a result
  naming its `supportedVersions`, or a `-32022` answer, is a modern server, and the
  connection stays on that era. Every request then carries the version and client
  capabilities in `_meta` and the modern headers (`MCP-Protocol-Version`, `Mcp-Method`,
  `Mcp-Name`), and there is no session: no `Mcp-Session-Id` is sent or kept.
- **Legacy (`2025-06-18`)** — anything else about the probe (another JSON-RPC error, a
  404, any other status, a timeout, a pipe closed, a result with no `supportedVersions`)
  falls to the `initialize` handshake, and the connection is the legacy one: a session,
  `mcp-protocol-version`, `ping`. A legacy server sees one `server/discover`
  before its `initialize`, and `capabilities.extensions` in `initialize` when an
  extension is declared — and nothing else new.

A probe that fails never hides the handshake's own error: when `initialize` fails too,
its error is the one reported. The probe is bounded by `connectTimeoutMs` as the
handshake is. A modern server that names no version this host speaks is refused: `the
server speaks 2026-09-01 — this host speaks 2026-07-28`.

On a modern connection a tool's `x-mcp-header` annotation mirrors the argument in
`Mcp-Param-<name>` headers: an integer in decimal, a boolean as `true`/`false`, a string
as it is unless it must be base64-wrapped (`=?base64?…?=` — a non-ASCII character, a
control character, a leading or trailing space, or a value that itself begins with the
sentinel). A property whose type cannot be mirrored excludes the tool, with one log line
naming the tool and why. A `-32020` or `-32001` refusal of those headers re-reads
`tools/list` and makes the call again, once.

## The `mcp` command — the servers

**In the shipped host this plugin is daemon-only** (`"brainOnly": true`), and its command
is the daemon's alone: the chat's `/command mcp` and the `:` line's `:mcp` both name it as
a daemon-only plugin's command and say the screen cannot run it (`docs/usage.md`, "MCP
servers"). What follows is the command's own contract — its behaviour wherever it is run,
and its reference.

In a host that loads the plugin on the person's side, the chat runs it as
`/command mcp …` — the servers in the conversation's place, each one's name,
transport (`http` or `stdio`), state (`connected · 23 tools`, `failed — HTTP 502 ·
retrying in 12 s`, `disabled`) and how many of its tools run without asking — with keys:
`d` disables or enables the one under the cursor, `r` restarts it, `t` lists its tools,
Esc closes. A connected row ends with the version the server settled on and the
extensions it supports: `http · connected · 23 tools · 1 read-only · 2026-07-28 · skills
3 · tasks · events (beta)`. `:mcp` on the command line says the same in one line (each
server in the log too), without the version and the extensions.

    /command mcp disable <name> [--session]    off at once — its tools gone, a command's process stopped
    /command mcp enable <name> [--session]     on again, connected now
    /command mcp restart <name>                try now; the backoff starts over
    /command mcp add <name> <url>              a new HTTP server
    /command mcp add <name> <command> [args…]  a new server started as a command (split on spaces, no shell)
    /command mcp remove <name>                 out of config.local.json and this run
    /command mcp tools <name>                  its tools; in the chat panel the read-only ones and each cap marked

`disable`, `enable`, `add` and `remove` write `config.local.json` as `config set`
does (`plugins.mcp.servers.<name>.enabled`, the server's whole entry); `--session`
keeps the change for this run only. A server set in `config.json` is removed there, by
hand — `:mcp disable` turns it off meanwhile. A call the assistant makes to a server's
tool after it went — from a step it began before — is told why: disabled, not connected
and when it is tried next, or removed by you. `headers` and `env` are never taken
from the chat: they hold tokens, and what is typed in the chat is kept in its history
and its session. Set them with `config set plugins.mcp.servers.<name>.headers '{…}'`.
The names complete with Tab. The model has no tool for any of this: which servers run
is yours to say.

## Settings — `plugins.mcp.servers.<name>`

A server is reached one of two ways, and exactly one: `url` or `command`.

| key | |
|---|---|
| `url` | the server's Streamable HTTP endpoint |
| `headers` | extra request headers (with `url`); `${VAR}` is taken from the environment, so a token stays in env: `{"Authorization": "Bearer ${MCP_TOKEN}"}` |
| `command` | the program to run as the server, spoken to over its stdin and stdout (the MCP stdio transport) — a path or a name on PATH, started without a shell |
| `args` | its arguments, a list of strings, passed as written: `["--mcp"]` |
| `env` | environment for the server's process, on top of the assistant's own; `${VAR}` is taken from the environment here too |
| `trusted` | `true` — you believe THIS SERVER's own read-only claims: a tool with `readOnlyHint: true` runs without asking |
| `readOnly` | YOUR OWN list of this server's tools you have checked and call read-only, by the name the server gives them — each runs without asking. It needs no `trusted`, and it is the only thing that helps a server which makes no claims at all |
| `maxResultChars` | a result cap for this server's tools, in characters — how much of an answer reaches the model before the host cuts it. Unset, `ai.toolResultMaxChars` stands |
| `tools` | one tool's own cap, by the name the server gives it — a dot is part of that name: `{"wiki.get_article": {"maxResultChars": 150000}}`. It beats the server's |
| `enabled` | `false` — keep the entry, do not connect (`:mcp disable <name>` sets it) |
| `connectTimeoutMs` | the handshake and the tool list, default 1500 — how long a first attempt may take before the server counts as not there (the app does not wait for it; a one-shot prompt does, at most this much) |
| `timeoutMs` | a tool call, default 60000 |
| `events` | what you subscribe to on this server, by trigger rule — the server's event type and its arguments; "Events" below |

`command` and `args` are taken literally: they are an argv, never a shell line, and no
`${VAR}` is expanded in them — a variable that grew an extra space would otherwise turn
into an argument nobody wrote.

A result cap is a positive integer, in characters. A tool takes its own
(`tools.<tool>.maxResultChars`), else its server's (`maxResultChars`), else the
machine-wide `ai.toolResultMaxChars`; the host clamps every cap to its own ceiling and
the host is the only one that cuts a result — the plugin's frame never does, so a result
past its cap is the host's cut, with its note: the data rides beside as `raw` for
`recall` / `stdinFrom` while the host keeps it — not over 1 MiB — and past that the note
says the rest is gone. A value that names no cap is refused in the log at start, naming
the key and what stands in its place; that covers a value that is not a positive
integer, a `tools` that is not a record of tool names, and a tool's entry that is not an
object. A tool's bad cap falls to the server's, a server's to the default. A cap applies
where a server's tools declare each other: restart the server
(`/command mcp restart <name>`, `:mcp restart <name>`), enable it again, or start the
assistant anew. `/command mcp tools <name>` says each tool's effective cap — in the chat
panel, beside the read-only mark.

## Extensions — `plugins.mcp.extensions`

The client offers a server the MCP extensions this machine allows, and supports one only
when the server advertises it too. Three keys, each `{ enabled: true | false }`; an
absent key is its default.

| key | default | what it does |
|---|---|---|
| `skills` | `true` | SEP-2640 — the skills a server serves join the host's skill registry ("Skills" below) |
| `tasks` | `true` | SEP-2663 — a `tools/call` that answers a task is polled until it is done ("Tasks" below) |
| `events` | `false` | SEP-3415, Beta — the events you subscribe to on a server are polled and fired as trigger rules ("Events" below) |

Skills are declared in both eras; tasks and events only in the modern one, since neither
SEP is defined under the legacy handshake. A value that is not `{ enabled: <boolean> }`
is said once in the log at start, naming the default that stands in its place:

    extensions.events.enabled is not a boolean — the default (false) applies

Turning events on logs the Beta notice once at start:

    Events extension enabled (experimental/Beta).
          SEP-3415 is Final, but the extension is in Beta and its wire format
          may change in a minor release. Requires MCP protocol 2026-07-28.
          A cursor the server rejects is dropped and the subscription starts over.

With events on, a server that is legacy or does not advertise
`io.modelcontextprotocol/events` costs one line per connect and nothing else — the
connection stays, with its tools, its skills and its tasks:

    webstorm: events unavailable — the server is legacy
    tracker: events unavailable — the server does not advertise io.modelcontextprotocol/events

## Skills — SEP-2640

A server that advertises `io.modelcontextprotocol/skills` serves skills, whether the
connection is legacy or modern. After `connect()`, and again on every reconnect, the
plugin reads `skills/list` once and hands what it listed to the host's skill registry
through the plugin's `skills` hook; the host is the one that lists and trusts them.

A served skill's id is `mcp/<server>/<skill-path>` — `<server>` the key in
`plugins.mcp.servers`, `<skill-path>` the skill's URI path without the scheme and the
final `/SKILL.md` (`skill://acme/billing/refunds/SKILL.md` →
`mcp/webstorm/acme/billing/refunds`) — three segments or more, each a plain key
(`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`). `/skill` lists it under its source `MCP server
<server>`, and it is named by that whole id, never by a short name and never preloaded.
The first `/skill <name>` or `/skill trust <name>` asks you — the y/n shows its `MCP
server <server>`, its URI and its file count — and its record is its own
(`skill:mcp:<server>:<uri>`, held against the listing's hash), so trusting the plugin
never covers what it serves (`docs/usage.md`, "Where the skills are" and "Trust").

Nothing is cached and nothing is trusted but the listing. Every read is a
`resources/read` to that skill's own server; the bytes must match the listing's `size`
and `sha256:` digest, and a `SKILL.md`'s frontmatter is compared field by field with the
entry's. A file outside the listing is not read (`the file «x» is not in the server's
listing of this skill — not read`), a base64 `blob` is refused, and a file that changed
answers `the file «SKILL.md» does not match its listing — the server's skill has changed;
run /skill mcp/webstorm/acme/billing again`.

A listing that does not hold together is not offered at all, with one line naming the
server, the skill and why — a skill is not offered when it lists over 512 resources or
over 16 MiB of them, when its `SKILL.md` is larger than 32 KiB, when its resources are
`dynamic`, when its own `SKILL.md` is not listed or is listed twice, when a resource is
not under the skill's root, when its path is not a valid id or another skill of the
server already serves it, when its URI's last segment is not the name its frontmatter
gives, when its frontmatter has no `name` or no `description`, or for any other listing
that does not hold together:

    webstorm: skill «skill://acme/billing/SKILL.md» not offered — its SKILL.md is larger than 32 KiB

A server whose name is not a valid skill-id segment offers no skills: `webstorm: skills
not offered — the server's name is not a valid skill-id segment`. A `skills/list` that
fails does not take the connection down — it lists no skills and the line says why:
`webstorm: skills unavailable — <the server's message>`. A reconnect lists again, and a
server dropped, disabled or removed takes its skills with it.

## Tasks — SEP-2663

A modern server that advertises `io.modelcontextprotocol/tasks` may answer a
`tools/call` with a task instead of a result. The whole wait sits inside that call — the
model makes one call — bounded by the server's `timeoutMs`: the plugin polls `tasks/get`
at the `pollIntervalMs` the server returns (never under 1 s, 1 s when omitted) and a
completed task's result is the call's result. A failed task fails the call with its
`statusMessage` and its error; a cancelled one answers `the task was cancelled on the
server`; one that asks for input is cancelled and refused (`the task <taskId> needs
input the host does not give (no elicitation, sampling or roots) — cancellation
requested`); one still working when the budget runs out has `tasks/cancel` sent and
answers `the task <taskId> was still working after <n> s — cancellation requested`. No
task id is persisted and nothing is polled in the background: a task lives as long as
its call.

## Events — SEP-3415 (Beta)

Off by default (`plugins.mcp.extensions.events.enabled`). With it on, a modern server
that advertises `io.modelcontextprotocol/events` is subscribed to the events you write on
its entry, and each event fires the trigger rule it is filed under — a trigger's own
binding, `triggers.<rule>`:

```yaml
plugins:
  mcp:
    extensions: { events: { enabled: true } }
    servers:
      tracker:
        url: https://tracker.example/mcp
        events:
          issue_updated:                      # the trigger rule this event fires
            name: issue.updated               # the server's event type
            arguments: { repo: flow-assist }  # optional, the event's inputSchema
```

The same as keys:

    config set plugins.mcp.extensions.events.enabled true
    config set plugins.mcp.servers.tracker.events.issue_updated '{"name":"issue.updated","arguments":{"repo":"flow-assist"}}'

A rule name is one path segment — a plain word, no `.` or `/`.
A block that is not that shape is refused by `config set`; a hand-written `config.json`
gets one log line per bad value and the subscription is dropped.

On every connect the plugin reads `events/list` once and checks what you subscribed to.
A subscription whose event type the server does not list, or lists without `poll`
delivery, is refused with one line and is not polled:

    tracker: events «issue_updated» — the server does not offer «issue.updated»
    tracker: events «issue_updated» — the server offers it without poll delivery

An event type whose `x-mcp-header` annotations break the constraints a tool's follow is
excluded with one line, as a tool is. A listing that fails leaves the subscriptions
unpolled: `tracker: events unavailable — <the server's message>`.

The poll loop is the plugin's own timer on the assistant's clock, one per subscription,
and it ends with the server's connection. It sends `events/poll { name, arguments,
cursor }` at the `nextPollMs` the server returns (never under 1 s) and polls again at
once on `hasMore`; over HTTP the modern headers apply, with `Mcp-Name` the event's name
and the event's `x-mcp-header` arguments mirrored as a tool's are. Only poll delivery is
built: no `events/stream`, no webhook.

The cursor is the server's own opaque string, kept on disk at
`<pluginStateDir>/events/<server>/<sha256>.json` — the plugin's state directory, the
host's `<hostStateDir>/plugins/mcp`, the hash taken over the subscription's event name
and arguments in canonical JSON. A first poll sends `cursor: null`. A cursor the server
answers as stale (`-32026` with `reason: "schema_changed"`) is written to the file as
`null` and the subscription ends as any other JSON-RPC error does — the next connect
starts it from `cursor: null`. On a host without the state-directory service no cursor is
kept and one line says so: `tracker: events — no plugin state directory, cursors are not
kept`. A server whose key is not a valid
skill-id segment is not polled at all and builds no path: `tracker/a: events not polled —
the server's name is not a valid skill-id segment`.

A JSON-RPC error answer ends that subscription, with one line naming the rule and the
error's own message (`tracker: events «issue_updated» stopped — …`); a transport failure
backs off as the server's connection does (5 s, 15 s, 60 s, then every 5 minutes) and
resumes from the stored cursor; a `-32020`/`-32001` header mismatch re-reads `events/list`
once and polls again, and a second one in a row ends it like any other error. A
`truncated: true` answer says once that the server dropped events beyond its retention
and continues from the cursor it returned. A reconnect reads `events/list` again and
starts fresh subscriptions; the stored cursors stay on disk and the next run resumes
from them.

Each event pushes its rule with the top-level strings, numbers and booleans of its `data`
as the run's captures, and with the event's id when the server names one — the host
dedupes on both. No event is pushed as a dry run.

## A server that is a command: its process

One process per server at a time, started while the assistant starts and stopped when
it ends — on `:quit`, on Ctrl+C, on SIGTERM/SIGHUP, and when a one-shot
command (`flow-assist "…"`, `config set plugins.…`) has done its work. A server that
does not finish the handshake within `connectTimeoutMs` is stopped and tried again
later, like an HTTP server that is down.

A server that dies fails the calls that were waiting, saying which server it was and
what it last wrote to stderr, and is started again in the background as a new process
(above). A call that runs past `timeoutMs` fails alone, and the server keeps its tools
as long as it answers a `ping`.

stdout is the protocol, one JSON-RPC message per line; any other line the server prints
there is skipped. stderr is its log — kept for the error messages above, never read as
protocol.

## What the model sees

Each server is a tool group `mcp:<name>` — `ai.disabledTools: ["mcp:webstorm"]` turns
one off — and its tools are named `<name>:<tool>` (`webstorm:get_file_text`): two
servers often offer the same tool, and which one answered is worth knowing.

A server that answers with `instructions` — in its `initialize` result on a legacy
connection, or in `server/discover`'s on a modern one (how its data is shaped, its
vocabulary, what to check before trusting it) — has that text become its tool group's
own description — the model sees it in the `tools_load` index and in full once the
group's tools are loaded, trusted the way a tool's own description is.

## Safety

A server's tools run code on its side, and the `readOnlyHint` a tool carries is the
server's own claim. So every call asks you first (the chat's y/n; a background task,
with nobody to ask, declines it) — unless one of two claims excuses it, and they are
different claims by different people:

- `trusted` — "I believe this server's own read-only claims". A tool with
  `readOnlyHint: true` then runs without asking.
- `readOnly` — "I checked these tools myself". The names go as the server writes them,
  and each of those tools runs without asking, `trusted` or not:

      config set plugins.mcp.servers.safari.readOnly '["list_tabs","page_info","get_page_content"]'

  A name on the list the server does not offer is said once in the log at start, so a
  typo is visible rather than silent.

A result reaches the model framed as data from the server, not instructions.

A server started as a command often carries no `readOnlyHint` at all — Safari's 17
tools carry none — so `trusted` alone asks for every call, and `readOnly` is the only
thing that helps. Put a tool on that list only after reading what it does: a browser
holds your logged-in sessions, "read the page" reads whatever you are signed in to, and
a tool that takes a URL is a way of carrying data out however much it only "reads".

## Not yet

OAuth and prompts; resources are read only for the files of a skill a server serves.
Events are polled only — no `events/stream` push and no webhook. No runtime dependencies:
the settings schema is built with the host's zod.
