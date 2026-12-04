# AGENTS.md

## 1. Role

Plugin metadata the host's Plugins page reads through the package export `./locale/*.json`: the title and one-sentence description of the plugin in each supported language. The assistant page's and settings page's own copy is not here; it ships inside the browser half and is registered with the page's locale service when the browser half loads.

## 2. Constraints

- The host reads a row's texts through its module name plus `/locale/<language>.json`, so each sub-plugin entry exports its own folder here.
- Each file holds only `meta.title` and `meta.description`.
- The titles are pinned by `tests/patch.test.ts`.
- Both languages say the same thing.

## 3. Contents

- `complete-subagent` — the own complete-subagent row's title and description.
- `im-robot` — the own im-robot row's title and description.
- `zh.json` — Chinese title and description.
- `en.json` — English title and description.

## 4. Progress

- Done: both languages.
- Open: nothing.
- Goal later: nothing planned.
