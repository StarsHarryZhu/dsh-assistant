# AGENTS.md

## 1. Role

Development scripts. The package installs no development dependency of its own: the compiler, the test runner, React, and the host packages are symlinked from the sibling harness checkout, which also lets a `link:` install of this package resolve its peers at runtime. The two sub-plugins the assistant carries are copied into `vendor` from their own repositories.

## 2. Constraints

- `link-dev.mjs` writes only inside this package's `node_modules`; `vendor.mjs` writes only inside `vendor`. Neither touches the network.
- An existing real directory in `node_modules` is never replaced; only stale symlinks are moved.
- `vendor.mjs` copies what the sub-plugins' repositories have built, so build there first.

## 3. Contents

- `link-dev.mjs` — links the toolchain from the harness checkout.
- `vendor.mjs` — copies the built host halves of complete-subagent and im-robot, with their licenses and versions, into `vendor`.

## 4. Progress

- Done (2026-11-01): the toolchain links.
- Done (2026-12-03): `vendor.mjs`; the links to the two sub-plugins' folders are gone, since nothing loads them from there any more.
- Open: nothing.
- Goal later: nothing planned.
