# AGENTS.md

## 1. Role

The identities, defaults, and data shapes both halves of the plugin read from the settings row: the package, preset, and panel ids, per-assistant defaults and the one-time import of legacy preferences, the workers' models, the personas an assistant can talk in, and the assistant list (one entry per assistant: its name, the optional form of address for its user, its folder, conversation, and what it changed from the defaults), WeChat request and WeChat state shapes with defensive readers; DeepSeek's peak hours, which the host and the Plugins screen both read; and what the task board reads from the workspace beside the host: the file names, time in the user's zone, and the schedule's line formats. The settings row is the channel between the assistant page and the host, so every reader accepts any stored value and keeps only well-formed entries.

## 2. Constraints

- No runtime dependency and no environment-specific API: the module compiles into both the host emit and the browser bundle. Time goes through `Intl` only, with one cached formatter per zone.
- Readers never throw on malformed input. A missing task file starts empty. Invalid JSON, duplicate ids and unknown fields prevent edits.
- Peak hours are Beijing time, Monday to Friday, and computed at UTC+8 (Beijing keeps no daylight saving time); Chinese public holidays are not tracked.

## 3. Contents

- `archive.ts` — workspace ZIP request and result shapes with defensive readers.
- `settings.ts` — ids, defaults, data shapes (the standard workspaces an assistant takes over among them), readers, and the folder-name rule.
- `record-tools.ts` — the names of the assistant conversation's own tools and the plain titles of their calls.
- `silent.ts` — the reply a turn with nothing to say gives, which the browser half hides.
- `peak.ts` — DeepSeek's peak hours: the default, reading and writing the setting, the stretch an instant falls in, the next off-peak instant, and the coming stretches.
- `files.ts` — the assistant folder `.assistant/` and the names of the files in it that both halves read.
- `personas.ts` — the personas an assistant can talk in (for now only `assistant`), the default, and the persona a stored id names.
- `time.ts` — time in the user's zone: the primitives (an instant's local date and time, a local time's instant, date arithmetic, the `HH:MM` shape), the zone the profile records, the calendar context, the clock line, the week window, and the task board's calendar window. Its formatters, the zones it has checked, and the readings it has made are kept per zone, since every model step and every board refresh asks for the same few again.
- `ddl.ts` — the schedule's item shape and repeats (rule, each time's start and end, first and last date), the week view, today's items, and an item's line in a zone; also parses the Markdown `ddl.md` of earlier versions, for moving it.
- `schedule-store.ts` — `schedule.json`: items (a short title, a description, their times) with their reminders, read tolerantly and written in order.
- `tasks.ts` — `tasks.json`, the task board: versioned JSON, field validation, task ids and the dismissal marker.
- `week-layout.ts` — one week of the schedule on a time grid in the user's zone, for the board's week view and the schedule picture.
- `schedule.ts` — the task board's calendar: the schedule placed on the days of a month, Monday first, within the calendar's window, and the undated items.

## 4. Progress

- Done (2026-11-02, user request): each assistant's own settings and the list of worker models, which is never empty; no default workspace location.
- Done (2026-11-01): ids, defaults, shapes, readers; request actions with options, and the connection, options, and diagnosis in WeChat states.
- Done (2026-11-05, user request): the heartbeat and quiet hours among each assistant's settings, and where the user said they are.
- Done (2026-11-06, user request): `wechatMediaDays`, how long the WeChat inbox keeps files (0 for good); `im_route` and `media_copy` titles in place of `im_send` and `temp_move`.
- Done (2026-11-15, user request): the off-peak switch and peak hours among the shared settings, with their reader.
- Removed (2026-11-16, user request): the mailbox shapes, the mail check interval, the hidden `mail` switch, and the mail tools' titles.
- Removed (2026-11-17): the unused `INTERNAL_FIELDS`.
- Done (2026-12-07, user request for the task board): the zone primitives (`time.ts`, formerly the host's `calendar.ts`) and the schedule parser (`ddl.ts`, formerly the host's) moved here whole, both being pure, so the browser half can read the schedule; the workspace file names have one home, `files.ts`; `calendarWindow` gives the calendar's twelve months from the first of last month.
- Done (2026-12-12, user request): a repeat takes each time's end (`endTime`, an earlier one on the next day) and the dates it repeats between (`from`, `until`), which the week view, the board's month and week, and the schedule file all keep to.
- Done (2026-12-13, user request): `.assistant/`, the folder that holds every file the assistant keeps; each assistant's `birthdayGreeting` (off by default) and `persona` (`assistant` by default), with the persona list.
- Open: nothing.
- Removed (2026-12-03): each assistant's planner settings; the readers drop those an older version stored.
- Done (2026-12-15, refactor): `time.ts` keeps one offset formatter per zone, remembers which zone names are valid, and memoizes `local()` readings (bounded); the calendar context went from about 0.5 ms to 0.05 ms and reading the profile's zone from 31 µs to 10 µs, with the same text.
- Removed (2026-12-15, the user's decision): `birthdayGreeting`; the reader drops one an older version stored.
- Done (2026-12-15, user request): a schedule item's `description`, read also from the `note` earlier versions wrote, and carried into the task board's day items.
- Goal later: nothing planned.
