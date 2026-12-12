# AGENTS.md

## 1. Role

The browser half, bundled by `build.js` into one module-loader factory. It registers the Assistant row in the left sidebar, which leads straight to an assistant's conversation, with a page behind it that holds the form creating an assistant; and the settings every assistant shares on the Plugins screen. An assistant's conversation opens in the host's own conversation view (the user chose its look over a self-drawn one, accepting that plugins which change that view reach it too); while that view shows an assistant conversation, the browser half makes the title a menu that switches assistants or creates one, adds a task board tab (the schedule as a calendar and the work handed to workers), an IM tab (the WeChat connection), and the assistant's own settings tab to the view tabs, and marks the root so the composer's permission picker is hidden, and the whole composer under the task board tab; its model and effort pickers stay usable.

## 2. Constraints

- Every class has the `dsa-` prefix. Rules on host markup: the title beside the header menu is hidden (`nav:has(+ * .dsa-switcher)`, so a split pane's other session keeps its title), and under the root attribute `data-dsh-assisstant-session` they hide `[data-slot='conversation.input.permission']` (workspace-write with automatic refusal matches no host preset and reads "Custom"), and show the plugin's Chinese name in place of the hidden preset's id in the header label; the IM tab and the settings tab are where the permission is picked, one value shown in both. The host re-pins the permissions anyway; the model and effort are the composer's.
- Every settings page looks alike, after the user's `dsh-btw` page: a label above each control in one column at most 360px wide, plain group headings, an outlined button at the end, which is Restore defaults.
- Both settings pages save each change on their own, with no Save button, and Restore defaults asks once more before it acts (the user's choice, 2026-11-30). A save comes 600 ms after the last change and writes only the values the user changed, over what is stored at that moment, so a value the host stores meanwhile (a time the assistant set from the chat) shows at once and is never written over. A refused write is tried once more. Closing the page saves what is still waiting. An emptied name is not saved, and leaving the field brings the stored name back. Restore defaults on the Plugins screen sets every shared value, the worker models included; on the settings tab it clears the assistant's own settings, the permission included, and keeps its name, form of address, folder, and temporary quiet hours.
- The Plugins screen holds what every assistant shares (worker models, compaction, balance reminder, persona and profile limits, DeepSeek's peak hours and whether work waits for off-peak hours); the settings tab holds what each assistant has for itself (name, form of address, permission, schedule, heartbeat, quiet hours, watchdog, WeChat). The user drew that line. The permission picker writes at once, as it does in the IM tab.
- The sidebar page asks the host to open the conversation again a few times while it stays up: the host may still be switching to its panel when the page first draws, and then shows the panel over the conversation.
- An assistant cannot be created without a workspace folder, and not in another assistant's folder. There is no default location. Where the user is, in their own words, is optional; the assistant works out the time zone from it.
- Assistant conversations are left out of the host's session lists by answering `ctx.sessions.list` and `ctx.workspaces.list` with those ids removed and `byId` whole, so the conversation still opens and its workers panel stays. Not by setting `origin: 'subagent'` on a row: the conversation's own view reads it. The sidebar's content search can still find them.
- In an assistant conversation, `[data-chat-flow-kind='turn-trigger']` rows are hidden, and so is every row of a turn a host note started that ended with nothing said or done: heartbeats would otherwise draw two rows each. Anything else in such a turn, an error included, keeps it in view.
- Numbers and clock times show what is typed, an empty box included, and are corrected when the field is left (nearest bound, whole numbers except the balance threshold, the previous value when nothing readable was typed); a number or a time is saved only once the field is left or Enter is pressed, so nothing half typed is ever stored.
- Worker models are a multi-choice menu with no "same as the conversation": the last one cannot be unchecked.
- Menus portal to the body because the conversation header clips overflow.
- The task board, IM, and settings tabs follow the host's Chat (0) and Trajectory (10) tabs, in that order, and come before plugin tabs, which start at 20 (`VIEW_ORDER`).
- The task board reads `schedule.json` (never drawing its reminders), `tasks.md`, and `profile.md` of the conversation's workspace through `remote.workspaceFiles` (on every supported host), never through the settings row, and again every five seconds while it is open: the host's change stream needs its supervised-stream wrapper, which this bundle does not rely on. A missing file reads as empty. It has no composer (the user's request, 2026-12-07): the stylesheet hides the composer's seat, the session slot's next sibling, while the session's view holds the board, by host slot names only; only the active tab's view is mounted, so the composer is back on every other tab. Its calendar shows twelve months from the first of last month in the profile's zone (this computer's until one is recorded), with today highlighted in the host's DeepSeek blue whichever day is chosen (the user's request, 2026-12-08), as a month or as a week, dates across and the user's time down, which this browser remembers (the user's request, 2026-12-11; the week view draws from `shared/week-layout.ts`, as the schedule picture does); its archive, restore, and delete are requests through the settings row, for finished tasks only, and deleting asks once more. The header menu comes before the preset label at -10 (`SWITCHER`).
- The tabs and the header menu exist only while the conversation view holds an assistant conversation: those lists are shared by every session, so they are registered and removed as the view changes.
- Imports outside the bundle are limited to `react`, `react/jsx-runtime`, and `react-dom`; host services are typed structurally in `host.ts`.
- Every control is inline: the desktop shell has no `window.prompt`.
- The assistant list, WeChat requests, and task board requests are written through the settings form of the settings row; the host writes its findings back the same way.

## 3. Contents

- `index.ts` — registrations, the watcher that adds the tabs, the header menu, and the root attribute.
- `host.ts` — structural types of the host props and client services.
- `page.tsx` — the page behind the sidebar row: opens the assistant last shown here, or the create form (name, what it calls you, required workspace), or lists assistants whose conversation is not ready.
- `switcher.tsx` — the assistant's name in the conversation header, as the menu that switches assistants or creates one.
- `menu.tsx` — the dropdown both menus use.
- `im.tsx` — the IM tab: QR binding, then the account, the conversation's model and effort, the assistant's permission (also used by the settings tab), send mode, commands, the fixed settings disabled, diagnosis, reconnect, removal.
- `board.tsx` — the task board tab: the schedule as a week or a month with the chosen day and the undated items, and the tasks by status, failed ones in red, with archive, restore, and delete.
- `image-row.tsx` — `schedule_image`'s call in the conversation: its title, and the picture once drawn, opened in the host's preview on a click.
- `record-row.tsx` — the plain title a record tool's call shows in the conversation.
- `hidden-sessions.ts` — leaves assistant conversations out of the host's session lists.
- `silent-turns.ts` — marks the host-note turns that said nothing (only thinking, or the silent reply) and did nothing, retried model requests and context rows such as the clock included, and in those that did something the silent reply's row alone, for the stylesheet to hide.
- `assistants.ts` — assistant list and WeChat request nested workers over the settings form (an assistant's changes are patched over what is stored), and the assistant last shown in this browser.
- `settings.tsx` — both settings pages, each saving its changes on its own and offering Restore defaults: the shared one with the workers' models and the off-peak settings, and each assistant's own, which also renames, sets the permission, and deletes it.
- `qr.tsx` — draws a QR code as SVG.
- `locales.ts` — copy, Chinese first.
- `styles.css` — the stylesheet, inlined by the build.
- `css.d.ts` — the type of the inlined stylesheet module.
- `vendor` — vendored third-party code.

## 4. Progress

- Done (2026-11-01, user request): the page creates an assistant with a name, an optional form of address, and a workspace.
- Done (2026-11-01, user request): the self-drawn conversation is gone; assistants open in the host's conversation view with the IM and settings tabs.
- Done (2026-11-02, user request): the IM and settings tabs sit right after Trajectory.
- Done (2026-11-02, user request): record tools' calls read in plain words in the conversation; the host's generic row ignores a tool's `presentCall`, so each has a keyed row.
- Done (2026-11-02, user request): the sidebar row opens a conversation directly and the title is the assistant menu, replacing the list page; the workspace folder is required; settings split into shared and per-assistant; worker models are a multi-choice menu; every settings page, the IM tab included, takes the `dsh-btw` look.
- Done (2026-11-03, reported by the user): the real desktop app and the bound IM tab with a real phone.
- Done (2026-11-05, user request): assistant conversations no longer appear under Ungrouped or a workspace; the settings tab has the heartbeat and quiet hours; the create form asks where the user is.
- Done (2026-11-06, user request): the settings tab sets how many days the WeChat inbox keeps files.
- Fixed (2026-11-06, found on Desktop 0.2.2-rc.1): every heartbeat turn was hidden, reminders included, because 0.2.2 marks no reply as the turn's answer; a turn now stays in view when a step's Markdown body says anything but the silent reply.
- Fixed (2026-11-09, found on Desktop 0.2.2-rc.1): a heartbeat whose model request the host retried (five 502s, seven minutes) stayed in view with its `[silent]`, because its `model-retry` row counted as saying something; that row is now quiet. The oldest turn on screen, whose trigger row is above the loaded page, is judged by the absence of a person's message instead of by its trigger. The watch also follows text-only changes, so a streamed reply's last piece re-marks its turn.
- Fixed (2026-11-16, found in the 0.2.2-rc.3 test host): a assistant turn answering a worker's report with `[silent]` stayed in view when the policy's clock line was drawn in it as a `context` row; that row is now quiet.
- Done (2026-11-15, user request): the settings tab also picks the permission; the Plugins screen sets DeepSeek's peak hours, corrected when the field is left, and whether work that can wait waits for off-peak hours.
- Done (2026-12-07, user request): the task board tab between Trajectory and IM, without the composer under it (the user's follow-up the same day).
- Done (2026-12-08, user request): today's date is highlighted in the calendar: its number in a filled circle and its cell tinted, in the host's own blue for light and dark modes; checked on a 0.2.2-rc.5 test host in both.
- Done (2026-12-11, user request): a week and month switch on the calendar, the week with overlapping items side by side and whole-day items above; the schedule picture shown under its tool call. The picture's row finds its conversation by the root's assistant mark, since a tool view is not given its session.
- Open (2026-11-15): the sidebar row's first click once did nothing on Desktop; the page now asks again while it stays up. One click opened the conversation on the packaged 0.2.2-rc.3 host (2026-11-16, from the new-session page and the Plugins page); the real Desktop app has not been tried.
- Fixed (2026-11-16, found on a 0.2.1-rc.5 test host when the floor went back down): a host-note turn answering `[silent]` stayed in view there, because rc.5 marks the answer row with `data-turn-process-answer` and draws its text without a reply body; such a row now speaks only when it says more than the silent reply.
- Known limits: other plugins' changes to the conversation view also apply to assistant conversations; the sidebar's content search can still find assistant conversations.
- Removed (2026-11-16, user request): the Mail tab (`mail.tsx`, `mail-icons.tsx`) and its copy and styles, after a short pause behind a hidden switch; the IM and settings tabs are 11 and 12 again.
- Done (2026-11-17): the unused `wechat.badge` copy and an unused import are gone, and the silent-turn pass groups rows without copying a turn's list for each row.
- Done (2026-11-30, user request): both settings pages save each change on their own, and the Save button became Restore defaults, asked once more. On a 0.2.2-rc.5 host installed from npm, with a fake home and a mock model: an address saved by itself and left the stored watchdog alone; a number typed was not stored until the field was left; a checkbox saved; Restore defaults cleared the assistant's settings and kept its name and form of address, and on the Plugins screen reset the shared values and kept the assistant list; the profile's root `cordis.yml` stayed as it was. Built into `lib/client.js` with Desktop quit; the real Desktop app has not been tried.
- Removed (2026-12-03, the user's decision): the settings tab's complex-task planner.
- Done (2026-12-03): in a host-note turn that did something, such as tidying the records, the row that says nothing but the silent reply is hidden and the rest stays in view.
