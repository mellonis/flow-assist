# ___NAME___

A flow-assist plugin: ___DESCRIPTION___

Enable it:

```sh
ln -s ../___NAME___ plugins-enabled/___NAME___
flow-assist plugins trust ___NAME___     # once, for this link
```

No dependencies: the sources ship as they are. Add one, and you also need a
`build` script that bundles it into `package.json`'s `main` (React and flowtty
stay external) — a published plugin ships no `node_modules`.

The contract — every hook, tools, commands, keys, screens, publish: docs/plugins.md.
