---
name: agent-authoring
description: Load when writing or fixing a flow-assist agent file, a scope or a skill's SKILL.md. Where each file lives, the header keys, how the name and the parameters read, and the docs/usage.md headings that hold the contract.
---

# Writing an agent file, a scope or a skill

This is a route, not the contract. The contract is docs/usage.md of the
flow-assist checkout, in three sections: «§ Agent files», «§ Scopes» and
«§ Skills». A reference marked with the section sign is that page's heading,
spelled exactly as its heading; where two sections share a sub-heading name, the
section it stands under is named beside it. Read the section the task needs;
nothing here overrides it.

## The three files

- **An agent file** — `.flow-assist/agents/<name>.md` in the project, or
  `~/.config/flow-assist/agents/<name>.md` in the person's config directory; a
  plugin's are named `<plugin>/<name>`
  («§ Agent files» — «§ Where the files are»). The name is the file's basename
  without `.md`: letters, digits and `-`. The project's file shadows the
  person's of one name.
- **A scope** — a header and no body: `.flow-assist/scopes/<name>.md` or
  `~/.config/flow-assist/scopes/<name>.md`, the same name grammar; a plugin's as
  `<plugin>/<name>`. The names `global` and `bare` are built in and no file may
  take them («§ Scopes» — «§ Where the scopes are»,
  «§ Scopes» — «§ Include, exclude and the two built-ins»).
- **A skill** — a directory `<name>/SKILL.md`: `.flow-assist/skills/<name>/` or
  `~/.config/flow-assist/skills/<name>/`, the directory's name the skill's name
  (letters, digits and `-`). Files beside `SKILL.md` belong to the skill
  («§ Skills» — «§ Where the skills are»).

## The header keys

- Agent files: `description` (required), `params`, `tools`, `scope`, `skills`,
  `auto`, `model`, `writes`, `on-ask` — nothing else
  («§ Agent files» — «§ The file»).
- Scope files: `description` (optional), `include`, `exclude`, `tools`, `skills`,
  `skills-list`, `drop`, `model`, `auto`, `writes` («§ Scopes» — «§ The file»).
- A skill's `SKILL.md`: `description` (required), `name` (optional, must equal
  the directory's name); any other key is read and ignored
  («§ Skills» — «§ The file»).

`skills` is the one key that reads differently in the two: on an agent file it
names skills; on a scope it is the mode — `none`, `listed` or `preload` — and the
scope's `skills-list` is the key that names skills
(«§ Scopes» — «§ Skills mode», «§ Scopes» — «§ The file»).

## The rules the model breaks first

- **The name is the basename.** On an agent file and a scope file never write a
  `name:` key — an unknown key is an error («§ Agent files» — «§ The file»,
  «§ Scopes» — «§ The file»); on a `SKILL.md` `name:` is optional and must equal
  the directory's name («§ Skills» — «§ The file»). A file whose basename is not
  letters, digits and `-` before `.md` is not an agent or a scope
  («§ Agent files» — «§ Where the files are»,
  «§ Scopes» — «§ Where the scopes are»).
- **`params` are filled by name.** The prompt spells one `{{name}}`; a `{{name}}`
  `params` does not declare is an error, and so is a declared parameter the
  prompt never uses. Single braces are left alone
  («§ Agent files» — «§ The file»).
- **`{{name}}` stays on one line.** A placeholder that spans lines is body text,
  not a parameter.
- **On the command line, values go in `params` order** — the last takes the rest
  of the line, or any is `name=value` before the positional ones
  («§ Agent files» — «§ Arguments»).
- **A skill is cited by its id** — its name, or `<plugin>/<name>` for a plugin's —
  in an agent file's `skills:`; a scope's `skills-list:` takes `<plugin>/<name>`
  only, the slash required. A start that names a missing, ambiguous or untrusted
  skill fails and nothing starts
  («§ Skills» — «§ Agent files and skills», «§ Scopes» — «§ The file»).
- **A scope that names skills brings the `skill` tool by itself** — `tools:` does
  not need to write it — and the run's skills index then names those skills only,
  not every skill the host holds. `exclude: skill` (or `!skill` with `*`) takes
  the tool away, `skills: none` carries none
  («§ Scopes» — «§ Skills mode», «§ Scopes» — «§ Include, exclude and the two built-ins»).
- **`model:` on an agent file is a role** (`fast`, `deep`), never a model id; a
  scope's `model:` is a model ref — a class or `<provider>/<id>` — and stands in
  place of the file's («§ Agent files» — «§ Which model it runs»,
  «§ Scopes» — «§ The model a scope names»).
- **`writes` is `allow`, `ask` or `deny`** — what the work may change, `ask`
  when omitted; **`auto` is `ask`, `reads` or `all`**, capped by
  `agents.maxAuto` («§ Agent files» — «§ What it may do»). A `scope:` replaces
  both with its own (still capped), and its `tools:` is the exact tool list, the
  file's `tools:` unused («§ Agent files» — «§ The file»,
  «§ Scopes» — «§ The file»).
- **`on-ask` is a JSON list of rules** for the run's y/n and question pauses
  when nobody is there: `match` is `kind`, `tool` or `pattern`, never an
  argument; `do` is `decline`, `accept` or `{"answer": "…"}`, and `accept`
  reaches only what the run's `auto` mode already gives
  («§ Agent files» — «§ How it answers the night's questions»).
- **A start records trust only when the person makes it.** A project file asks
  at its first start and again after its content, or a scope of its chain,
  changes; the assistant never asks the person to trust a file — they start it
  once with `/subagent @<name>`. A start from a command the assistant runs
  records nothing, and a skill loads only once its content is recorded
  («§ Agent files» — «§ Trust», «§ Skills» — «§ Trust»).

## Where the rest is

- What `/subagent @<name>` accepts and how a start asks
  («§ Agent files» — «§ Arguments»,
  «§ Agent files» — «§ The assistant starts one»).
- The convention's reviewer file — «§ Agent files» — «§ The reviewer».
- `include`, `exclude`, last-wins and cycles
  («§ Scopes» — «§ Include, exclude and the two built-ins»).
- `/scope`, the pending choice and its one-shot rule
  («§ Scopes» — «§ `/scope`»).
- `/skill`, the skill's keys and what the assistant sees
  («§ Skills» — «§ `/skill`», «§ Skills» — «§ What the assistant sees»).
- Agent files and skills side by side
  («§ Skills» — «§ Agent files and skills»).
