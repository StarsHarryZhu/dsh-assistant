# AGENTS.md

## 1. Role

The vitest specs. Host modules and entry plugins run against fake host services from `helpers.ts`; the browser half is loaded from the built `lib/client.js` exactly as the page loads it and rendered with real React under jsdom. `npm test` builds first, so the browser specs always see the current bundle.

## 2. Constraints

- No spec touches the network, the user's profiles, or files outside temporary directories.
- Fakes mirror only what the code under test calls; when the code starts using more of a service, the fake grows with it.
- The browser specs use the built bundle, never the source modules, for registration and rendering.

## 3. Contents

- `helpers.ts` — fake context, tool registry (with Desktop 0.4.1 restrictions, dispatch guards, and Cordis effect return validation), sessions, agents, `dshAssisstant` service, and `own()`, the path of a workspace's file in its `.assistant/` folder.
- `shared.test.ts` — settings readers, each assistant's own settings, worker models, and assistant list planning.
- `balance.test.ts` — balance queries and the reminder.
- `fence.test.ts` — the tool fence's block list, by name and prefix.
- `calendar.test.ts` — the calendar and the clock line.
- `ddl.test.ts` — the `ddl.md` parser and the week view.
- `reminder-reply.test.ts` — which model requests a due reminder answers, and the stream it answers with.
- `schedule-tools.test.ts` — the schedule tools over `schedule.json`, the reminders due at each look, the assistant's view, and the move from `ddl.md`.
- `week-layout.test.ts` — the week grid: overlapping items side by side, the axis widened for early and late ones, whole-day and many-day items above, deadlines, repeats.
- `week-image.test.ts` — the schedule picture: the SVG, its cross-platform pure-Node PNG at full size, font fallback, and `schedule_image` saving it in `.assistant/temp/`.
- `workspace-zip.test.ts` — workspace ZIP round trips, ordinary compressed ZIP files, safe merges, and damaged or unsafe archives.
- `assistant-folder.test.ts` — the `.assistant/` folder made again when deleted, an earlier version's files moved in without overwriting, and the move done once per assistant.
- `watchdog.test.ts` — the watchdog, including a worker forgotten when its turn ends and a nested worker's stall reported to its lead.
- `unfinished.test.ts` — the ledger of running work: what closing the app cuts off, what it does not, a start told from a reload, and the note.
- `heartbeat.test.ts` — the daily brief, reminders, wake-ups (those for off-peak hours held through the peak), fixed local heartbeat times, midnight and restart skips, clock changes, quiet hours, notes for later heartbeats, a start of the app, the daily tidying and clean-up, the ask to keep WeChat open, restarts, with a clock moved by hand.
- `quiet.test.ts` — daily and temporary quiet hours, and where a reminder goes.
- `answer-guard.test.ts` — one-time checks for unanswered user inputs and worker results without destinations.
- `assistant-tools.test.ts` — `im_route` with and without files, the outbound file checks (a taken-over workspace's files too), `wake_after` (with `off_peak` too), `heartbeat_note`, `wake_cancel`, `quiet_set`, `brief_set`, `media_copy`, the inbox clean-up, and the tool titles.
- `hidden-sessions.test.ts` — assistant conversations left out of the session lists.
- `silent-turns.test.tsx` — which turns are marked to be hidden, retried requests, context rows, the oldest turn on screen, and text-only updates included, and the silent reply alone in a turn that did something.
- `wechat-link.test.ts` — the WeChat link (binding, reconnect, diagnosis, options, status sync) a notice taken back once the robot is up, and a bound account shown as not connected while it is off.
- `peak.test.ts` — DeepSeek's peak hours: reading the setting, weekdays and weekends in Beijing time, the next off-peak moment, the coming stretches, and the assistant's context in the user's time.
- `policy.test.ts` — a turn holding the user's message sent back to answer; the policy for both roles (the assistant's block list over the global tools seen on the user's Desktop, assistant-owned tools like `schedule_image` exempted from the dispatch guard, a new plugin's tool getting through, an installed complete-subagent's tools refused while the own one is off, and a worker getting every global tool), a worker with nested workers of its own, the off-peak context, the taken-over workspaces' registration and context, and the compactor.
- `plugin.test.ts` — the settings row, the two sub-plugins' rows coming and going, external `workspace/session-deleted` cleanup and recovery, its peak hours, and waking an assistant after a start of the app with what was cut off. Also exercises the policy and real WeChat outbox with both network loops disabled.
- `records.test.ts` — the record tools over real files, and what is over: deleted by date, or shown to the model.
- `task-status.test.ts` — reading the host's settlement notice, moving a worker's tasks as it works and ends, keeping its state for a task named later, and passing every message on unless asked to keep it back.
- `model-research.test.ts` — when the host looks the worker models up (missing, changed, old notes; off-peak; grouped by eligible owner, one at a time, retries, a lost worker and a 90-day inactivity timer) and the research worker's task.
- `tasks.test.ts` — `tasks.json`, validation and legacy task conversion, the conversation's `task_set` and its limits, the board's requests, and the start note's working tasks.
- `takeover.test.ts` — which standard workspaces an assistant takes over in each mode, what it reads about them, their settings, and registering and releasing them as writable folders.
- `schedule.test.ts` — the task board's calendar: weeks, local days, spans, repeats, what is over, and the window's edges.
- `writer.test.ts` — the settings writer and its way out of open settings transactions.
- `own-plugins.test.ts` — the assistant's own complete-subagent and im-robot with the real vendored code: model lists by root session, stale note writes, which agents see which tools in either start order, presets and copies coming back, their folders, an installed copy kept out of the presets while the own one is off, and what is taken over from installed ones.
- `vendor.test.ts` — the vendored copies: their versions, licenses, and that they load nothing this package lacks.
- `patch.test.ts` — the bundle patch (the sub-plugins' rows and titles, the worker's skill rows, and the built-in skill folder expression run the way the loader runs it), the manifest (nothing that would make an install fetch dsh-mails), and the locale titles.
- `workflow.test.ts` — the prompts: the rules the design depends on, 0.4.1-alpha.2 capability guidance (web image search, safe worker `cua_run_code`, direct `schedule_image`, `read-only` handling), the choice of a worker's model by the model notes, asking before forcing a model, switching a worker stopped by its model, looking an unknown error up instead of guessing or dropping it, and other plugins' tools among them.
- `client.test.tsx` — the built browser half under jsdom: opening from the sidebar row, the create form, the header menu, the Session panel's task groups and live worker links, the view tabs and preserved native composer pickers, the IM tab, four settings categories (including fallback model controls and native switches), confirmed deletion via `deleteSession` (with `session/not-found` and `archiveSession` fallback), legacy preference migration and the two-column IM view, the standard workspaces group and its folding list, their auto-save (what waits, what the host stores meanwhile, closing the tab) and Restore defaults.
- `agents-md.test.ts` — this documentation set.

## 4. Progress

- Done (2026-11-01): specs for every module and entry.
- Done (2026-11-01): specs for the borrowed prompt rules.
- Done (2026-11-02): specs for the conversation title and the view tabs' place.
- Done (2026-11-02): specs for the record tools, repeating items, and time-zone conversion; the shell-command specs went with the commands.
- Done (2026-11-02): specs for the required folder, the header menu, per-assistant settings, and the multi-choice worker models.
- Done (2026-11-05): specs for the heartbeat, quiet hours, the assistant's new tools, the time zone, and the hidden session rows.
- Done (2026-11-06): specs for `im_route`, `media_copy`, the inbox clean-up, and the WeChat inbox folder.
- Done (2026-11-15): specs for DeepSeek's peak hours, off-peak wake-ups, and the permission in the settings tab.
- Removed (2026-11-16, user request): every email spec, with the code it covered; one spec pins that no npm or git install fetches dsh-mails.
- Done (2026-11-30): specs for the assistant keeping `model_notes_set` and `switch_worker_model`, and for its rules on choosing a worker's model by the model notes, asking first, and switching a stopped worker.
- Done (2026-11-30): specs for the block-list fence and the prompts' rule on other plugins' tools.
- Done (2026-12-01): specs for a worker without a block list and for its skill rows, the built-in folder expression included.
- Done (2026-12-03): specs for the assistant's own sub-plugins; the group's specs went with it.
- Open: an end-to-end spec in a real host belongs to the scratchpad run, not here.
- Removed (2026-12-03): the complex-task specs, with the code they covered.
- Done (2026-12-03): specs for unfinished work after a start, notes for later heartbeats, and tidying the records.
- Done (2026-12-14): specs for taking over the host's standard workspaces.
- Done (2026-12-15): `takeover.test.ts` takes `within` from the host's `files.ts`. The fake host no longer offers the projection service, which nothing reads since 0.2.1-rc.5 support ended. The birthday greeting's specs are gone with it; specs for a schedule item's description (the tool, the model's lines, `recall`, the old `note`, the task board).
- Done (2026-12-29): specs for live native `sandboxPolicy` tracking, per-assistant chat fallback (`ACCOUNT_QUOTA`, HTTP 402, HTTP 429/400 billing refusals, sticky multi-step rerouting, `replayState` stripping, and rate-limit/transport exclusions), and native Settings/IM switches.
- Done (2027-01-02): specs for 1.0.5 / DSH 0.4.1-alpha.2 — pure-Node cross-platform PNG schedule rendering (`week-image.test.ts`), `deleteSession` and `archiveSession` fallback (`client.test.tsx`), external `workspace/session-deleted` cleanup and recovery (`plugin.test.ts`, `hidden-sessions.test.ts`), Cordis effect return checks (`helpers.ts`), `schedule_image` dispatch-guard exemption (`policy.test.ts`), and 0.4.1-alpha.2 prompt rules (`workflow.test.ts`).
- Done (2027-01-02): specs for 1.0.6 duplicate-delivery prevention — `deliveryContext` in `channelText` (`policy.test.ts`), `findDuplicateFiles` / `im_route` duplicate handling (`assistant-tools.test.ts`), automatic-turn vs user-turn `routeChat` blocking (`plugin.test.ts`), and outbox handoff wording (`unfinished.test.ts`, `heartbeat.test.ts`, `workflow.test.ts`).
- Goal later: nothing planned.
