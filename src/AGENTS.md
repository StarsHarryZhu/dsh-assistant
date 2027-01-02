# AGENTS.md

## 1. Role

All source of the package. The entry modules at this level are the plugins the bundle patch mounts: the settings row (the package root), the rows of the two sub-plugins, the policy that both hidden presets mount with a role, and the compactor inside the assistant preset's compaction group. `host` holds the host modules and prompts they share, `shared` the identities and data shapes both halves read, and `client` the browser half. Build output goes to `lib/` with the same layout.

## 2. Constraints

- No email (the user's choice, 2026-11-16): nothing here reads, links, or mentions a mailbox; dsh-mails is a separate package.
- Entry modules export `name`, `inject`, optional `Config`, and `apply`, as the loader expects.
- Host code imports only `@deepseek-ai/cordis`, `@deepseek-ai/schemastery`, `@deepseek-ai/dsh-tools`, Node built-ins, `./host` or `./shared`, and, from the two `host/own-*.ts` modules, this package's `vendor` folder (types from anywhere); host types are structural mirrors in `host/types.ts`.
- `client` never imports `host`, and `host` never imports `client`; both may import `shared`.
- Relative imports carry their `.ts` extension; the build rewrites them.

## 3. Contents

- `index.ts` — the settings row: settings, assistant list, `dshAssisstant` service, running the own complete-subagent and im-robot for as long as their rows are on, with the data taken over from earlier versions, the workers' model list, conversation titles, balance polling, WeChat link, watchdog, heartbeat, the ledger of running work, DeepSeek's peak hours, the user's time zone, and `workspace/session-deleted` cleanup and recovery. The settings row also carries workspace ZIP requests and writes their results.
- `complete-subagent.ts` — the own complete-subagent's row, which asks the settings row to run it.
- `im-robot.ts` — the own im-robot's row, which asks the settings row to run it.
- `policy.ts` — the policy for the assistant and worker presets: prompts, contexts, the clock in the user's zone, live DSH `sandboxPolicy` tracking (without overwriting native permissions), the own complete-subagent's tools, tool fence (each role's block list `DENIED_TOOLS` plus scoped dispatch guard with `ownTools` exemption so preset-local tools like `schedule_image` bypass prefix denials such as `schedule_*`; every other global tool passes), the assistant's own tools, the off-peak context, balance tool, `/ddl`, and for workers keeping one waiting for its nested workers.
- `compactor.ts` — compacts an assistant conversation after a turn that reached the configured ratio.
- `host` — host modules and the two prompts.
- `shared` — identities, defaults, and data shapes shared by both halves.
- `client` — the browser half: the sidebar row and create form, the header menu, the IM tab, and the settings pages.

## 4. Progress

- Done (2026-11-01): all four entries, with specs.
- Done (2026-11-01): the assistant policy undoes permission changes made in the conversation view; the settings row mirrors im-robot's status events for the IM tab.
- Done (2026-11-02): the settings row titles each assistant conversation with its assistant's name.
- Done (2026-11-02): the policy registers the record tools for both roles, in the preset's scope.
- Done (2026-11-02): the settings row, policy, and compactor run on 0.2.1-rc.5, and failures in their listeners and timers stay inside the plugin.
- Done (2026-11-02, user request): each assistant keeps its own schedule, watchdog, and WeChat settings; workers run a model the assistant picks from a list the settings row hands complete-subagent, and only the conversation is pinned.
- Done (2026-11-05, user request): the settings row runs the heartbeat in place of the daily brief's timer and the host's automation tasks; the policy tells the time in the user's zone and registers the assistant's own tools.
- Done (2026-11-15, user request): the settings row holds DeepSeek's peak hours and the policy gives the assistant the off-peak context.
- Removed (2026-11-16, user request): the mailbox link, the mail agents, their quiet reports, and the mail tools and contexts, after a short pause behind a hidden switch.
- Done (2026-11-17, user request to refactor): the policy registers its prompt contexts through one nested worker and reads the schedule file in one place; its clock readings are held weakly by each agent instead of in a map that kept every worker session; the settings row reads the WeChat states through one function. Behavior is unchanged.
- Done (2026-11-30, user request): the assistant's tool fence keeps complete-subagent's `model_notes_set`, so the assistant can record what a research worker found about each worker model, and `switch_worker_model`, so it can move a worker stopped by its model to another one.
- Done (2026-12-01, user request): the worker's block list is empty; only the assistant's holds tools back.
- Done (2026-11-30, user request): the tool fence takes each role's block list instead of an allow list, so other plugins' tools, billion-context's compression among them, reach both presets; the list holds back what the root file's constraints rule out.
- Removed (2026-12-03, the user's decision): complex tasks on a model of their own, with the service calls, contexts, and tool filter they needed.
- Done (2026-12-03, user request): the settings row writes down the running turns of every assistant conversation, worker, and nested worker, and hands the heartbeat what a start of the app left, the records to tidy, and the deletion of what is over.
- Done (2026-12-03, user request): the settings row starts the assistant's own copies of both sub-plugins, the policy mounts the delegation tools in its preset, and the sub-plugin group is gone.
- Done (2026-12-03, user request): each sub-plugin has a row of its own again, over the same copies; the policy tells the conversation when background work is off.
- Done (2026-12-29): removed permission pinning from `policy.ts` (now reads live `sandboxPolicy`, failing closed to `read-only` if unavailable) and wired `host/chat-fallback.ts` from `index.ts` for per-assistant balance-exhaustion fallback.
- Done (2027-01-02): handled `workspace/session-deleted` in `index.ts` (detaching WeChat, clearing runtime state, and letting reconcile recreate the conversation) and hardened `ctx.inject` callbacks to read from the callback scope; exempted preset-local `ownTools` (`registerOwn`, including `schedule_image`) from the assistant dispatch guard in `policy.ts`.
- Done (2027-01-02): wired `chatDelivery` and automatic-turn duplicate file blocking in `index.ts` (`routeChat`), and surfaced WeChat outbox and recent delivery receipts in `channelText` (`policy.ts`, `deliveryContext`).
- Open: nothing here beyond the root file's list.
- Goal later: nothing planned.
