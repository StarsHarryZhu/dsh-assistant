# AGENTS.md

## 1. Role

Development scripts. The package installs no development dependency of its own: the compiler, the test runner, React, and the host packages are symlinked from the sibling harness checkout, which also lets a `link:` install of this package resolve its peers at runtime. The two sub-plugins the assistant carries are copied into `vendor` from their own repositories. This folder is the development copy; `deploy.mjs` copies one committed, built, and tested state of it to the stable copy the Desktop profile links.

## 2. Constraints

- `link-dev.mjs` writes only inside this package's `node_modules`; `vendor.mjs` writes only inside `vendor`. Neither touches the network.
- An existing real directory in `node_modules` is never replaced; only stale symlinks are moved.
- `vendor.mjs` copies what the sub-plugins' repositories have built, so build there first.
- `deploy.mjs` writes only the stable copy (`$DSH_HOME/local-packages/dsh-assistant`, its `.next` and `.prev`) and never the profile. It refuses while Desktop runs and loads either copy, and while this copy has uncommitted changes or a stale `lib/`, so a deployed copy is always one commit; it ships what `npm pack` would, plus links to the runtime peers.

## 3. Contents

- `link-dev.mjs` — links the toolchain from the harness checkout.
- `vendor.mjs` — copies the built host halves of complete-subagent and im-robot, with their licenses and versions, into `vendor`.
- `deploy.mjs` — builds, tests, and copies this development copy to the stable copy Desktop links.

## 4. Progress

- Done (2026-11-01): the toolchain links.
- Done (2026-12-03): `vendor.mjs`; the links to the two sub-plugins' folders are gone, since nothing loads them from there any more.
- Done (2026-12-07, user request): `deploy.mjs`, for the split into a development copy (this folder, on GitHub) and a stable deployed copy (what Desktop links).
- Open: nothing.
- Goal later: nothing planned.
