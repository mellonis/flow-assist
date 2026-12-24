# flow-assist

Shared agent instructions live in [AGENTS.md](./AGENTS.md).

## Release process

A release is made from a working clone, by hand — there is no CI for it. Version
0.2.1 is the first released this way; the steps below are the record of how it was
done and the checklist for the next one.

1. **Merge.** Fast-forward `master` to the release branch (or merge it), push both.
   v0.2.0 was cut from `master`; releases tag `master`.
2. **CHANGELOG.md first.** Every feature ships with an entry under its version
   heading — entries added after a version is published do not land retroactively.
   Move the `## Unreleased` items under `## <version> — <date>` and write the ones
   still missing.
3. **Bump in the same commit**: `package.json` `"version"`, `src/version.ts`
   `hostVersion()` (a test holds the two together), the four bundled plugins'
   `manifest.json` + `package.json` (a smoke test holds every bundled plugin at the
   host version), commit `chore(release): 0.2.1`, push.
4. **Tag**: `git tag v0.2.1 && git push origin v0.2.1`.
5. **Binaries.** `bun run test:binary` must pass before building (it checks the
   bundle holds no development React). Then one build per platform — Bun
   cross-compiles from one machine:
   `bun build --compile --target=bun-darwin-arm64 --define 'process.env.NODE_ENV="production"' src/cli.ts --outfile dist/flow-assist-darwin-arm64`
   (repeat with `--target=bun-darwin-x64`, `bun-linux-arm64`, `bun-linux-x64`).
   The macOS arm64 binary that runs on this machine needs
   `codesign -s - -f dist/flow-assist-darwin-arm64` — an unsigned copied binary is
   killed by the kernel on first exec (Killed: 9).
6. **Plugins.** The published plugins live in the static registry — the sibling
   `flow-assist-registry` checkout, served at `https://plugins.flow-assist.mellonis.ru/`
   (`public/` is its web root). Pack the four bundled plugins with `scripts/publish.ts`'s
   `packPlugin` (`gitlab`, `mcp`, `ops`, `repo` — the release assets carry the same
   tarballs), then add each to the registry:
   `cd ../flow-assist-plugins && bun publish.ts --archive <tarball> --out ../flow-assist-registry/public`
   (it copies the tarball and its manifest and rewrites `index.json`), commit and push
   `flow-assist-registry`.
7. **GitHub release**: `gh release create v0.2.1 -R mellonis/flow-assist
   --target master --title "flow-assist 0.2.1" --notes-file <notes>` with the four
   binaries, the plugin tarballs and the CHANGELOG section attached
   (`CHANGELOG-0.2.1.md`, whole section, as for 0.2.0). The body opens with a
   one-paragraph summary, then points at CHANGELOG.md at the tag for the full entries.
