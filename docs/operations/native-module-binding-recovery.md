# Native module binding recovery (`better-sqlite3`)

## Symptom

Any test that really opens sqlite fails on the import chain, not on its own assertion:

```
Error: Could not locate the bindings file. Tried:
 → …/node_modules/better-sqlite3/build/better_sqlite3.node
 → …/node_modules/better-sqlite3/build/Release/better_sqlite3.node
 → …
    at getConnection (server/modules/database/core/index.ts:162:14)
    at server/modules/notifications/vapid-keys.service.ts:7:12
```

`server/modules/providers/tests/model-config-write-path.test.ts` (the AC-023 criterion) reported
`tests 1 / pass 0 / fail 1` — a code-looking red whose cause was a dependency install.

## Cause

`better-sqlite3` ships a native addon that is built (or downloaded as a prebuild) by its **install
script**. On 2026-11-26 13:15 CST the main checkout ran:

```bash
npm ci --ignore-scripts --no-audit --no-fund
```

`--ignore-scripts` skips `better-sqlite3`'s install script (`prebuild-install` / `node-gyp`), so the
package directory contains only the tarball contents — no `build/`, and therefore no
`build/Release/better_sqlite3.node`. The `node_modules/.package-lock.json` mtime (13:16:15) matches
that install.

## Why one bad install reds every worktree

The task worktrees under `/data/home/yale/work/claudecodeui-worktrees/` do **not** have their own
dependencies: their `node_modules` is a symlink to the main checkout's
(`/data/home/yale/work/claudecodeui/node_modules`). When the shared directory loses the binding,
every worktree's DB-backed tests fail at once, and a per-file runner reports it as a family of
unrelated assertion failures.

## Detection (no repair)

The suite prelude runs `scripts/optional-deps-preflight.sh`. When the addon does not load it prints,
to stderr:

```
optional-deps-preflight: ENV-MISSING native=better-sqlite3 abi=137 expected-at=…/node_modules/better-sqlite3/build/Release/better_sqlite3.node — … (`npm ci --ignore-scripts`) …
optional-deps-preflight: FIX native=better-sqlite3 command="node scripts/repair-native-binding.mjs"
optional-deps-preflight: ENV-FAIL kind=environment-missing-native-binding …
```

A failed suite reports `ENV-VERDICT kind=environment-missing-shared-dependency` next to the
failures. The preflight only **checks** — it never rewrites the shared `node_modules`.

You can run the same check yourself:

```bash
node scripts/repair-native-binding.mjs --check
```

It exits `1` and prints the running ABI and the expected path when the binding is absent or
unloadable, and exits `0` when a real `new Database(':memory:')` loads.

## One-key repair

From the **main checkout** (the directory whose `node_modules` all worktrees link to):

```bash
node scripts/repair-native-binding.mjs
```

What it does:

1. A loadable binding is already there ⇒ no-op (idempotent).
2. Looks in the prebuild-install cache (`~/.npm/_prebuilds` by default) for a tarball whose name
   encodes **this node's** ABI (`process.versions.modules`), platform and architecture, and extracts
   `build/Release/better_sqlite3.node` from it.
3. If the cache only holds prebuilds built for another ABI/platform/arch, it **refuses** and exits
   non-zero. A wrong-ABI binary copied into place is worse than a missing one: the error moves from
   "cannot load" to a crash inside sqlite.
4. If the cache has nothing at all, it falls back to
   `npm rebuild better-sqlite3 --foreground-scripts`.

Then re-check:

```bash
node scripts/repair-native-binding.mjs --check   # exit 0
```

## Correct installs

Reinstall without skipping scripts:

```bash
npm install          # or: npm ci
```

Do **not** use `npm ci --ignore-scripts` on this repository: it leaves the native addon unbuilt.
If a script-free install is required for some other reason (sandboxing), run
`node scripts/repair-native-binding.mjs` immediately afterwards and confirm `--check` is green.

## Options

| flag | meaning |
| --- | --- |
| `--check` | read-only: exit `1` if the binding is missing/unloadable, `0` if it loads |
| `--root <dir>` | look up `<dir>/package.json` and `<dir>/node_modules` (test seam; default: this repo) |
| `--cache-dir <dir>` | prebuild cache (default `~/.npm/_prebuilds`; test seam) |

Exit codes: `0` OK/repaired, `1` missing/unloadable/refused/failed, `2` usage error.

## Verification

```bash
node --test scripts/repair-native-binding.test.mjs
```

The test builds constructed roots (every top-level `node_modules` entry symlinked except a real copy
of `better-sqlite3` with `build/` removed), drives the shipping preflight and repair entry points,
and proves the shared checkout's `better_sqlite3.node` bytes are unchanged by the demonstration.
