# dsh-assistant

English | [中文](README-zh.md)

A general-purpose chat agent for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), built on an **assistant + workers** architecture.

The assistant is the conversation: it plans, delegates, and approves. Workers do the work in the background. The design explores a more autonomous agent pattern, where the assistant manages worker context, model and reasoning effort, workspace, and permission approval instead of the user operating every tool. Single-window self-management of the assistant — its own context, model, and long-running work in one conversation — will be added progressively in later versions.

## Requirements

**DeepSeek Harness Desktop 0.4.1 (`>=0.4.1-alpha.2 <0.4.2`).** Desktop 0.4.0 and 0.4.1-alpha.1 users need the previous compatible release.

## Install

Install `@starsharryzhu/dsh-assistant` from the Plugins page of DSH Desktop, or from the command line:

```bash
dsh plugin --profile desktop add @starsharryzhu/dsh-assistant
```

Nothing else is needed: the two sub-plugins it uses are part of it.

## Architecture

Two hidden agent presets, one visible conversation:

- **Assistant** — the chat. It talks to you, records simple facts with narrow tools over fixed files, and hands everything else to a worker with `delegate`. It has no general file writes, shell, web, or official subagent tool, so it never blocks on work and can take your next message at any time.
- **Workers** — background agents on their own preset, with the working toolset. Each gets a `cwd` and may modify only that sub-workspace (plus temporary directories); anything else needs `request_write_access`, which the assistant answers.
- **Assistant as manager** — it chooses the worker's model and reasoning effort from the models you enable, passes your request in your own words, splits a big one among workers that run side by side, never polls for progress, and reports only results, decisions, or failures. Worker context stays out of the conversation; the assistant's own context is compacted automatically at a configurable ratio (50% by default).
- **Permissions** — workspace write by default, with automatic refusal outside. The assistant auto-approves in-workspace work that matches the task; a destructive or ambiguous change gets one plain-language question, never a modal. Each assistant can be set to read-only, workspace write, or full access, and can take over the app's standard workspaces (below).
- **Isolation** — the assistant's record tools exist only inside the two hidden presets, and this package's tools never appear in normal sessions. Other plugins' tools do reach the assistant, so a new plugin works there at once (billion-context's context compression, for one), except those the assistant's block list holds back: it gets no shell, file writes, web, other agents, widgets, host automation tasks, question tool, shared task board, official subagents, or change of working directory. Workers get every tool and every skill, the host's built-in skills included, so a plugin that opens its tools once its skill is loaded works there too.

## What you get

- The Assistant sidebar item opens your last conversation. Click the conversation title to switch, create or import an assistant.
- One long-running conversation per assistant, with automatic compaction.
- Choose the conversation model and reasoning effort in the composer. Select worker models separately in the assistant’s settings.
- The plugin maintains notes for checked worker models available in DSH. Unchecking a model for every assistant or losing it from the catalog pauses updates. Notes expire after 90 consecutive days of inactivity. Bringing the model back and checking it again during that time reuses its notes and resets the timer. When an active model has no notes yet, has changed, or its notes are over 90 days old (those wait for off-peak hours), the plugin starts a research worker. It uses the current model and reasoning effort of the assistant conversation that owns the task, even if that model is unchecked for regular workers. It checks official docs, model cards, pricing and independent evaluations, then records strengths, weaknesses and suitable reasoning efforts. The task appears on the board without waking the assistant. From then on the assistant picks each worker's model and effort by that table, in every conversation. The table is kept in `~/.dsh/plugin-data/dsh-assisstant/subagents/model-notes.json`. When no ticked model fits a task, it asks you before trying one anyway.
- A worker whose model runs out of quota mid-task is not started over: the assistant moves it to another ticked model, and it carries on with everything it did so far, as when you switch models in a chat. Only when every model has refused does it tell you, once.
- **Errors are not swallowed**: when a worker or the assistant itself fails, the assistant gets the error's own words. One it does not know is looked up on the web by a worker first; then it carries on, switches models, or tells you the real reason instead of a guess. A WeChat message whose answer failed gets the reason on WeChat too.
- Records as plain files in the workspace's `.assistant/` folder: schedule (`schedule.json`, with each item's reminders), task board, lists, memos, logs, profile, persona, projects, the WeChat inbox, and temporary files. The folder is made with the assistant, and made again by itself if it is deleted (what it held is gone, though); workers do their work in the rest of the workspace, never in it. Passwords, card numbers, and ID numbers are never recorded. What is over is **deleted for good**: schedule items once they are older than the first of last month (the calendar shows last month) and things ticked off a week ago by themselves, and once a day the assistant goes over the rest — lists whose occasion has passed, memos no longer true, finished projects, logs of something that has ended. What still holds is never deleted for its age, and files in the workspace are never touched.
- A schedule with reminders the assistant writes and the app sends at their time, word for word, in the app and on WeChat if you like; a `/ddl` week view, a daily brief every morning, and a watchdog. Each item has a short title (看牙医) and a description with the rest of what you said (the clinic and room, what to bring); the calendar shows the title, the chosen day's list shows the description under it, and the assistant always reads both.
- Things that repeat (medicine every day, a piano lesson every week, rent every month, a birthday every year) are one item each, with the hours of each time (every Tuesday 14:00–15:30; an end earlier than the start is on the next day) and, when it does not go on for good, the day it starts and the day it stops (this term only, until the end of December). After its last day it is reminded of no more and goes like any other past item.
- Every message you send gets an answer: when the assistant would end your turn without a word, the app sends it back to reply.
- A **Task board** tab, between Trajectory and IM: the schedule as a month or a week (dates across, your time down), from the first of last month for twelve months, and the tasks the assistant handed to workers — working, not started, failed, or done — each with what it is about. The assistant adds the tasks and names each one's worker (`.assistant/tasks.json`); where each stands follows that worker, and a failed one says why. Click Ignore on a failed task to move it to Done and keep the error and worker link. Click a task card with a linked worker to open the conversation. Daily cleanup removes only the board entry 90 days after completion or dismissal by default. Set the retention period to 0 to keep completed tasks indefinitely. Older archives can still be restored or deleted. The same tasks show in the host's session panel (the button at the top right of the conversation), one group per status (working, not started, failed, done) that folds on its title; a status with no task shows no group, and hovering a task shows its detail and worker. Click a task with a linked worker conversation to open it. Use the breadcrumb at the top to return to the assistant. Assistant conversations hide the Subagents section and the subagent count in the context card. Ordinary sessions keep both.
- Ask for your coming week as a picture and the assistant draws it (cross-platform pure-Node PNG rendering: macOS, Windows, and Linux) and sends it to WeChat if you like; pictures stay in `.assistant/temp/` for seven days.
- Regular heartbeats follow a fixed schedule from 00:00 every day in the assistant’s time zone, hourly by default. Midnight is skipped if the previous day’s last slot was less than 10% of an interval earlier. The same rule skips a heartbeat too close after a restart wake. Subsequent times stay fixed. Quiet hours suppress regular heartbeats. The assistant can still set separate wake-ups. It also **plans its own work over the coming heartbeats** by leaving itself a note for the n-th one from now, so something long goes on step by step without you asking. Whether a heartbeat with nothing due calls the model is a setting.
- **Unfinished work after a restart**: each time the app starts, every assistant is woken once and told which of its workers were cut off when the app closed. It decides which of them are still wanted and has them go on from where they stopped, with everything they had already done.
- Quiet hours, daily and temporary. Reminders inside them move to the evening before or the next morning; other WeChat messages wait for their end. The assistant changes them only when you ask.
- Your own time zone in the profile, worked out from where you say you are and from your schedule, never from the device.
- **A persona**: the tone the assistant talks in, picked in its settings. For now there is one, 助理 (warm, patient, brief, in plain words); more will follow. The assistant still fine-tunes how it talks to you in its own persona file.
- A balance reminder for the DeepSeek account, with configurable wording.
- **WeChat** shares the desktop conversation after you scan to connect. A turn that receives a WeChat message replies there by default. Desktop replies, later worker results and daily briefs stay in the app unless the assistant chooses to send them. If a worker result is ready and the assistant forgot to choose, it gets one more chance. No choice means the answer stays in the app. Scheduled reminders follow their own settings. Images, files, voice, and video you send are shown in the conversation and saved in `.assistant/IM/WeChat/` for 30 days (adjustable; 0 keeps them); the assistant copies a file out before working on it. Replies are text split into short messages; the assistant can also send pictures, videos, and files from its workspace, which show in WeChat as pictures, videos (MP4 and MOV), or files to open.
- DeepSeek off-peak hours: work that can wait — tidying files and notes, going through old material, research with no deadline — waits until DeepSeek's peak hours are over (Monday to Friday, 09:00–12:00 and 14:00–18:00 Beijing time, when the API costs twice as much), and the assistant tells you when it will be done. Anything you are waiting for or asked for now, reminders, and replies never wait.
- Tools kept apart in both directions by a block list.
- **Taking over standard workspaces** is off by default. With workspace write enabled, you can select individual workspaces or include all current and future ones. Access covers the main folder of each workspace's default environment. If you selected a folder and its path changes, tick the new path to grant access. Workers can organize files there, and the assistant can send files to WeChat or copy them back. Your ordinary conversations stay private. Those conversations may still change the same files. A folder containing an assistant's workspace is always excluded.

The plugin automatically converts `.assistant/tasks.md` to `.assistant/tasks.json` and checks the result before keeping the original as `tasks.md.migrated`. Task IDs, worker links, failure details and completion times carry over.

## Import, export and deletion

**Export** from the assistant’s **Settings → Basics and workspaces** tab. The export button is immediately to the left of **Delete this assistant**. Choose a destination outside its workspace. The ZIP opens directly onto the workspace contents, including `.assistant/`, other hidden files and empty folders. Keep the archive private. It can contain personal details, WeChat attachments and project files.

**Import** an assistant using the option below **New assistant**. You can also import from the first-run creation page. Select a ZIP and a workspace folder. Matching folders merge, files at the same relative path are replaced by the copies in the ZIP, and other files stay in place. Use a trusted archive and back up important files first.

The ZIP comment preserves the assistant's name and how it addresses you. For an ordinary ZIP, the assistant takes its name from the filename. Imports start a new conversation. Chat history, WeChat bindings and permissions outside the workspace stay with the original installation.

Use a single, unencrypted ZIP with regular files and directories, under 4 GiB both packed and unpacked, with at most 65,534 entries. Stored and Deflate entries are supported. Symlinks, special files and ZIP64 archives are rejected. If a file and a directory share a path, resolve the conflict before importing. Exporting to a folder that already contains a ZIP of the same name leaves that ZIP intact.

**Delete this assistant** in **Settings → Basics and workspaces** asks for confirmation. Deletion permanently removes the assistant conversation together with its worker subagents, side conversations, and scheduled tasks, and clears the WeChat inbox `IM/`, `profile.md`, `schedule.json`, `tasks.json`, the old task file and both schedule and task migration backups inside `.assistant/`. Export first to keep a copy.

The hidden `.assistant/` folder keeps the persona, memos, lists, logs, project records and temporary files. Look for `assistant-readme.md` at the workspace root. A new assistant in the same workspace can use the retained records. Existing ZIP exports stay intact.

## Settings

Open **Settings** in the assistant's conversation. Existing assistants each inherit the former shared preferences once. Subsequent changes affect only the selected assistant. New assistants use the factory defaults. The Plugins page points to these settings.

- **Basics and workspaces** covers names and standard workspace takeover. Chat permissions stay in the native DSH composer picker.
- **Models and costs** lets you enable an optional chat fallback model, select at least one worker model, and set compaction, the balance reminder and its check interval. DeepSeek off-peak work has one switch. Peak hours ship with the plugin.
  When the primary model hits an API or uncertain error before any output, a different backup model is tried only once. It never switches on Harness internal errors or cancellation. If the backup succeeds, the rest of the turn stays on that backup model. If the backup fails, the errors are kept and the turn stops. The next turn starts on the primary model again.
- **Schedule and tasks** covers reminders, heartbeat, quiet hours, the watchdog and retention of completed tasks.
- **Persona and profile** covers conversation style, self-correction and file length limits.

In **IM**, the left column contains connection and diagnosis controls. The right column contains WeChat replies, message length, inbox retention, send mode and commands. Both pages collapse to one column in narrow windows.

Changes save automatically. Numbers and times save on blur. **Restore defaults** asks first. Settings resets all four categories for that assistant (including worker and fallback models) while preserving names, folder, temporary quiet hours, chat permission and dedicated WeChat preferences. The IM reset affects only reply and file settings.

Choose a separate workspace for each new assistant. Settings flag overlapping folders and regular heartbeats fully covered by quiet hours. In read-only mode the assistant can still maintain its own records but cannot copy attachments into workspaces.

An assistant can replace an event and its reminders in one validated write. Failed validation leaves the original intact. The app and WeChat acknowledge reminders separately. Only outstanding handoffs are retried. Queue acceptance does not guarantee delivery over the network.

## Upgrading from 0.3.5 or earlier

At the first start after upgrading, every assistant's files move into the workspace's new `.assistant/` folder by themselves: the schedule, the task board, the profile, the persona, memos, lists, logs, the Markdown project records, the WeChat inbox `IM/`, and schedule pictures from `exports/`. Migration recognizes the old record formats and attachment names and leaves other files alone. Nothing is overwritten (a file whose name is already taken stays where it was, and the log says so), and the folders workers made under `projects/` stay where they are. Old messages that name a WeChat file by its earlier path still work.

## Upgrading from 0.3.3 or earlier

The schedule used to be the Markdown file `ddl.md`. At the first start after the update, each assistant's open items move into `schedule.json` by themselves (done items stay behind) and the old file is kept as `ddl.md.migrated`. If that backup already exists, both files stay where they are. Reminders used to come from a lead time the app worked out; now the assistant writes them, so at its next heartbeat outside quiet hours it adds them to the items still ahead.

## Sub-plugins

The assistant carries its own copies of two plugins that also exist on their own:

- `@starsharryzhu/complete-subagent` 1.0.2 provides delegation tools, worker model selection and write-access requests.
- `@starsharryzhu/im-robot` 1.0.3 — the WeChat bridge.

Both are listed among the assistant's components on the Plugins page, where each can be switched off: without Complete Subagent the assistant cannot delegate, and without IM Robot it cannot use WeChat.

It only ever uses its own copies, also while one of them is off. Installing, updating, switching off, or removing either plugin in DSH changes nothing in the assistant: an installed one works for your other conversations, with its own files and accounts, and never for the assistant's. WeChat accounts bound with an earlier version are taken over by themselves, without scanning again.

## Status and roadmap

Working today: the assistant/worker split, per-worker model and reasoning effort, workspace confinement with assistant-approved access, automatic compaction, records that are kept tidy, schedule and reminders, the task board and the week picture, heartbeats with the assistant's own plans, work taken up again after a restart, quiet hours, WeChat in and out, off-peak work, and the watchdog.

Next: single-window self-management for the assistant — its own context, model choice, and long-running work handled in the same conversation, with fewer handoffs and less supervision.

## Known limits

- The sidebar's content search can still find assistant conversations.
- WeChat lets the assistant write first only for about a day after your last WeChat message (more precisely, third-party reports say so; Tencent documents no rule). Shortly before that — and before quiet hours if it would close in them or soon after — the assistant asks you on WeChat to reply once. If the day has passed anyway, what could not be sent waits and goes out as soon as you write on WeChat again (up to a day old), and the IM tab says so.
- Heartbeats stop while the app is closed or the computer sleeps; what is still ahead is given on waking.
- Each start of the app and each day's tidying cost one model call per assistant, more when there is something to do.
- The app keeps its own copy of every image and file shown in a conversation, even after `.assistant/IM/WeChat/` has removed the original.
- Deleting `.assistant/` deletes what the assistant had recorded; only the empty folders come back.
- Only tools are isolated; global prompt contexts injected by other plugins are not filtered.
- The block list names only tools known to clash with the assistant's design; a new plugin's tool that clashes (one that writes files or runs commands from the host process) reaches the assistant until it is added.
- With billion-context installed, the host's own compaction is off in the assistant as everywhere: the auto-compaction setting does nothing, `/compact` is gone, and billion-context's prompts have the model compress its context itself.
- The assistant cannot send voice messages; an audio file goes as a file. Only files inside the assistant's workspace and the standard workspaces it took over can be sent, up to 100 MB each. Voice you send stays as raw SILK audio, with WeChat's transcript as its text.
- Chinese public holidays are not tracked: on one, work that can wait still waits for the usual peak hours to end. If your workers run a model that is not DeepSeek's, turn the off-peak switch off.
- Choosing a model in an assistant's conversation also makes it the default for new conversations, as in any conversation.
- Workers cannot modify anything outside their workspace and the standard workspaces the assistant took over.
- Switching takeover off stops new work in those folders; a worker already running there keeps its folder until it ends.
- Compatibility checks ran against the published 0.4.1-alpha.2 npm packages (`@deepseek-ai/cordis` 4.3.1-alpha.3, `@deepseek-ai/schemastery` 3.21.1-alpha.3, `@deepseek-ai/dsh-tools` 0.4.1-alpha.2). The Desktop 0.4.1-alpha.2 GUI, live models, later releases, and Windows/Linux runtimes have yet to be end-to-end verified.

## Development

```bash
node scripts/link-dev.mjs
npm test
```

`node scripts/link-dev.mjs` links the compiler, the test runner, and the host packages from a sibling DeepSeek Harness checkout. `lib/` is a committed build artifact, because `link:` and git installs do not build; run `node build.js` after changing `src/` (`npm test` builds first).

- `npm run vendor` copies the built complete-subagent and im-robot from their own repositories into `vendor/`; build them there first.
- `npm run deploy` copies one committed state of this folder to the stable copy a Desktop profile can link (`~/.dsh/local-packages/dsh-assistant`), keeping the one before it as `.prev`. It refuses while Desktop is running or this folder has uncommitted changes.
- Pushing a `v*` tag publishes to npm through `.github/workflows/publish.yml`.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). Third-party code retains its original licenses. Copyright (c) 2026 Starfield.
