---
name: plugin-migrate
description: Load when a flow-assist host update breaks a plugin or bumps the host API. What the numbers mean, what each kind of change takes from a plugin, and the order to check a plugin in after an update.
---

# Bringing a plugin to a new host

This is a route, not the contract. The contract is docs/plugins.md of the
flow-assist checkout; a reference marked with the section sign is that file's
heading, spelled exactly as its heading. Nothing here overrides it.

## What the numbers are

- `hostApi` in the plugin's manifest is one number (or a list of numbers) this
  plugin works under. The host reads it before importing the plugin's code: a
  number the host does not provide leaves the plugin skipped, named in `:plugins`
  and in the log, before a line of its code runs («§ Compatibility»).
- The `flowtty` range is the UI this manifest's screens are built for; it is
  checked only for a plugin with a screen half («§ Compatibility»).
- A plugin's version is its own contract with its publisher («§ Shipping it») —
  it says nothing about the host.

## What each kind of host change takes from a plugin

Read the host's own CHANGELOG.md between the two versions first; it names every
change a plugin can break on. Families to look for:

- **A hook or a service changed shape** — «§ What a plugin is given: `{ ui, host }`»,
  «§ The builder»: every hook's arguments and every service name live there.
  Compile and run: a missing member usually fails loud, a renamed one may not.
- **A tool's `ctx` gained or lost a member** — «§ Tools for the model»: every
  member is called with `?.` for this reason, so a host without one still runs.
- **The manifest gained a field or refused one** — «§ Where a plugin lives»,
  «§ Compatibility»: the manifest is read before the code, so its errors are the
  loader's words, not a stack trace.
- **A screen's contract shifted** — «§ Screens», «§ Screens the model can open»:
  panels, modals, how a model opens one.

## The order to check a plugin in

1. Read `«manifest.json»`: `hostApi` and `flowtty` cover the new host? A number
   no longer provided is the first thing to fix — nothing else reads yet.
2. Run the host and open `:plugins`: the plugin's own row says `incompatible: …`
   in the failing check's words. `L` the log has the same line plus what was
   skipped at boot.
3. Run the checks the plugin has; then the paths the change touches — a tool the
   model calls, a command the person runs, the screen, a y/n that writes.
4. Only then look at the diff the new host brought: a plugin that loads and runs
   under its declared numbers is done. Claiming a host feature its own numbers do
   not cover is a mismatch to declare in the manifest first.

## Hands off

A plugin is a guest: its files are its publisher's. When the host update would
need a change in the plugin's own code, stop at what the plugin's manifest and
tests show and tell the person what breaks — do not rewrite a plugin's sources
because a host moved under it.
