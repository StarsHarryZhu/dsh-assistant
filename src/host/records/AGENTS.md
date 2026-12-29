# AGENTS.md

## 1. Role

The record tools and the file formats behind them: quick reads and writes of fixed files in one user's workspace, all inside its `.assistant/` folder (`workspaceStore`), so the assistant conversation can record, change, and look up simple information in the same turn instead of starting a worker. Workers use the same tools, so each format has one owner.

## 2. Constraints

- The tools register in the hidden presets' scope only (`src/policy.ts`), never as global tools, so no other session sees them, and they appear in no fence's allowlist because a preset's own tools need none.
- Every path stays inside the assistant folder `.assistant/` of the workspace: fixed file names, or a name passed through `namedFile`. A store's root is that folder, never the workspace itself (`workspaceStore`).
- Format modules are pure, text in and text out; only `store.ts` touches files. Markdown records preserve hand-written lines. JSON schedule and task edits require a complete, valid read before writing.
- A tool call reads, edits, and writes without yielding, so calls in this process cannot overwrite each other; writes go through a temporary file.
- Use `readForChange` and `namesForChange` for edits and cleanup. Only a missing file or folder can start empty. Propagate other read failures so the old data survives.
- Tool results are `{ ok, message }` in English, since only the model reads them; a refusal is a normal result the model can act on, not a thrown error.
- What the model keeps for itself is in English: `profile.md`, `persona.md`, and project goals, status, to-dos, and notes. Schedule titles and descriptions, list items, memos, and log entries stay in the user's own words, because they are shown or read back to them; the formats of `ddl.md` and of list lines are unchanged for the same reason, and so is a reminder's prompt, which the automation page shows.
- The profile has no member list. Its form of address holds only what the user asked for in chat: the assistant's settings are the starting point, and this overrides them.
- Times in tool arguments and results are the user's own; the host converts them. Repeating items stay in local time in the file, one-off items in UTC. For a repeat, `date` and `end_date` are the first and last day it may fall on, and `time` and `end_time` each time's start and end, an earlier end being on the next day (the user's request, 2026-12-12).
- A reminder is text the model writes on one item: before each time it happens, or at a fixed moment for an item that does not repeat; the heartbeat sends it word for word, so a tool only checks it (WeChat connected, `<keep>` paired, `through_quiet` only in a turn holding the user's message, not already past) and says when it will go out, quiet hours included. An item gets no reminder unless one is written.
- A call may give a time in another zone (`time_zone`); the file holds UTC either way, and results show the user's own time. A repeating item follows the user's clock wherever they are.
- The profile's `Time zone` holds one IANA name, which `profile_set` checks: every time the host handles follows it. Its `Birthday` holds one real date, `MM-DD` or `YYYY-MM-DD` (no year after this one), which `profile_set` checks and writes in that form; an empty value removes it.
- The persona's fixed core has no way in: its fields are a closed list and its values one line. The host, not the prompt, enforces the setting, the cooldown, and the length limit; a change the user asked for passes the cooldown.
- What is over is deleted for good, never archived (the user's rule, 2026-12-03). `tidy.ts` deletes only what a date decides and changes no file that holds nothing over; everything that takes judgment is the model's, by the assistant prompt's "Keeping the records tidy"; the view names first the memos, lists, and projects without open to-dos whose every date has passed (`datesPassed`), a hint that never deletes anything by itself.
- Passwords, PINs, card numbers, and ID numbers are kept out by the assistant prompt's rule; no format detects them.

## 3. Contents

- `tools.ts` — the fourteen tool definitions: `add_schedule`, `delete_schedule`, `add_schedule_reminder`, `update_schedule_reminder`, `delete_schedule_reminder`, `list_update`, `memo_set`, `log_add`, `project_update`, `recall` for both roles, `record_delete`, `profile_set`, `persona_set`, `task_set` for the assistant.
- `store.ts` — one user's files: reads, atomic writes, name-safe paths, through the host's `files.ts`.
- `text.ts` — shared line edits: sections, insertion, one-line text, matching by name.
- `calendar.ts` — edits of `schedule.json` (its shapes belong to `shared/schedule-store.ts`): add or atomically replace an item with its reminders, delete one, add, change, or delete a reminder, mark reminders sent, prune (dated items stay until they ended before the first of last month, repeating ones until they stopped before it); the reminders due at a look, the view the assistant reads, and the items of an old `ddl.md`.
- `lists.ts` — `lists/<name>.md`: groups of things ticked off.
- `memos.ts` — `memo.md`: named facts, a new value replacing the old.
- `logs.ts` — `logs/<name>.md`: dated entries that keep their history.
- `projects.ts` — `projects/<name>.md`: goal, status, to-dos, notes.
- `profile.ts` — `profile.md`: lasting facts, one line per field, and the birthday: reading it and its stored form.
- `persona.ts` — `persona.md`: the adjustable lines and their change log.
- `recall.ts` — looks up all of the above by kind, name, dates, or keywords.
- `tidy.ts` — deletes what its date says is over, and shows the model the rest to tidy.
- `tasks.ts` — edits of `tasks.json`: the assistant's add, change, and remove, which leave done, failed, and archived tasks to the user, a task following its worker's state, dismissal, legacy archive support, restore, and delete, and the open and failed tasks as the model reads them.

## 4. Progress

- Done (2026-12-13, user request): every record lives in the workspace's `.assistant/` folder; the profile has a `Birthday` field, checked by `profile_set`.
- Done (2026-11-02, user request): all nine tools and repeating items, with specs in `tests/records.test.ts` and `tests/ddl.test.ts`.
- Done (2026-11-17): the `HH:MM` pattern and date arithmetic come from the parent folder's `calendar.ts` instead of local copies, and `tools.ts` exports the call card for the assistant's own tools.
- Done (2026-12-03, user request): `tidy.ts`; `record_delete` for a whole list, log, or project record (in place of `list_update`'s `delete_list`); `calendar_update` removes done items too; `project_update` takes to-dos and notes out.
- Done (2026-12-07, user choice for the task board's calendar): a dated schedule item is pruned only once it ended before the first of last month, not as soon as its time passes; `recall` marks a past one `(past)`.
- Done (2026-12-07, user request): `task_set`, the assistant's tool over `tasks.md`, the task board; a finished task stays until the user archives or deletes it on the board (the user's choice).
- Done (2026-12-12, user request): a repeating item with each time's end and the days it repeats between; reminders come only for its times in that range, the assistant's view leaves out a repeat that has stopped, and the daily pruning removes it once it stopped before the first of last month.
- Done (2026-12-15, refactor): `scheduleView` decides once per item whether it is over, which with the shared time readings took an 80-item view from 0.30 ms to 0.11 ms; `readText` (now in the host's `files.ts`) replaced the copies of the same reader in the settings row, the policy, and the workspace context.
- Done (2026-12-15, user request): a schedule item's `description` (one line, at most 500 characters), given to `add_schedule` and shown after the title in every line the model reads (`itemLine`).
- Open: try the tools with the real model and measure what their schemas add to each request.
- Goal later: a page or tab that shows these records to the user.
