/**
 * Keeping the records free of what is over (the user's rule, 2026-12-03). What a
 * date decides, the host deletes by itself once a day: schedule items that ended
 * before the first of last month (the task board's calendar shows the rest, the
 * user's choice, 2026-12-07), completed tasks past their retention period, and
 * list items ticked off over a week ago. Whether the rest
 * still matters takes judgment, so once a day the model is shown what there is,
 * what names only dates that have passed first, and deletes what has expired.
 * @module dsh-assisstant/host/records/tidy
 */
import { addDays, local } from "../../shared/time.js";
import { CALENDAR_FILE, TASKS_FILE } from "../../shared/files.js";
import { ASSISTANT_DEFAULTS } from "../../shared/settings.js";
import { pruneCompletedTasks } from "../../shared/tasks.js";
import { parseSchedule } from "../../shared/schedule-store.js";
import { itemLine, pruneSchedule } from "./calendar.js";
import { LISTS_FOLDER, pruneList, readList } from "./lists.js";
import { LOGS_FOLDER, readLog } from "./logs.js";
import { MEMO_FILE, readMemos } from "./memos.js";
import { PROJECTS_FOLDER, readProject } from "./projects.js";
import { namedFile } from "./store.js";
/** Longest view; the rest is a `recall` away. */
const MAX_CHARS = 5000;
/** How many open items of one list the view names. */
const MAX_LIST_ITEMS = 8;
/**
 * Delete what its date says is over.
 * @param store - the user's records.
 * @param zone - the user's IANA zone.
 * @param now - the current instant.
 * @param completedTaskDays - days to retain completed tasks for this assistant, or zero to keep them.
 * @param run - the heartbeat isolates failures and skips categories already completed today.
 */
export function pruneRecords(store, zone, now, completedTaskDays = ASSISTANT_DEFAULTS.completedTaskDays, run = (_, clean) => clean()) {
    run('tasks', () => {
        if (completedTaskDays <= 0)
            return;
        const tasks = pruneCompletedTasks(store.readForChange(TASKS_FILE), completedTaskDays, now);
        if (tasks !== undefined)
            store.write(TASKS_FILE, tasks);
    });
    run('schedule', () => {
        const schedule = pruneSchedule(store.readForChange(CALENDAR_FILE), now, zone);
        if (schedule !== undefined)
            store.write(CALENDAR_FILE, schedule);
    });
    run('lists', () => {
        const today = local(now, zone).iso;
        for (const name of store.namesForChange(LISTS_FOLDER)) {
            const path = namedFile(LISTS_FOLDER, name);
            const list = pruneList(store.readForChange(path) ?? '', today);
            if (list !== undefined)
                store.write(path, list);
        }
    });
}
/** A date in free text: 2026-12-03, 2026/12/3, 12/3, 12月3日; "11/25–28" ends on the 28th. */
const DATE = /(?<![\d/.:-])(?:(\d{4})(?:[/年]|-(?=\d{1,2}-)))?(\d{1,2})(?:[/月]|(?<=\d{4}-\d{1,2})-)(\d{1,2})日?(?:\s*[–—~～-]\s*(\d{1,2})日?(?![\d/:月年-]))?(?![\d/])/gu;
/** A date without a year this long before the day it was written down means the year after. */
const YEAR_AHEAD_DAYS = 180;
/**
 * @param text - free text.
 * @param written - the day it was written, "YYYY-MM-DD".
 * @param today - the local date.
 * @returns whether it names dates and all of them have passed.
 */
export function datesPassed(text, written, today) {
    const dates = [...text.matchAll(DATE)].flatMap(([, year, month, day, end]) => {
        const on = (y) => `${y}-${month.padStart(2, '0')}-${(end ?? day).padStart(2, '0')}`;
        if (Number(month) < 1 || Number(month) > 12 || Number(end ?? day) < 1 || Number(end ?? day) > 31)
            return [];
        const date = on(year ?? written.slice(0, 4));
        return [year === undefined && date < addDays(written, -YEAR_AHEAD_DAYS) ? on(String(Number(written.slice(0, 4)) + 1)) : date];
    });
    return dates.length > 0 && dates.every(date => date < today);
}
/**
 * What the records hold that only judgment can call over.
 * @param store - the user's records.
 * @param zone - the user's IANA zone.
 * @param now - the current instant.
 * @returns plain text for the model, or undefined when nothing is recorded.
 */
export function tidyView(store, zone, now) {
    const today = local(now, zone).iso;
    const passed = [];
    const files = (folder) => store.names(folder).map((name) => {
        const path = namedFile(folder, name);
        const at = store.mtime(path);
        const written = local(at ?? now, zone).iso;
        return { name, text: store.read(path) ?? '', written, changed: at === undefined ? '' : `, last changed ${written}` };
    });
    const sections = [
        ['Schedule items without a date of their own (delete with delete_schedule)', parseSchedule(store.read(CALENDAR_FILE))
                .filter(item => item.start === undefined)
                .map(item => itemLine(item, zone))],
        ['Lists', files(LISTS_FOLDER).map(({ name, text, changed, written }) => {
                const { open } = readList(text);
                if (open.length === 0)
                    return `${name}: nothing open, so it is over${changed}`;
                if (datesPassed([name, ...open].join('\n'), written, today))
                    passed.push(`the list ${name}`);
                const more = open.length - MAX_LIST_ITEMS;
                return `${name}: ${open.slice(0, MAX_LIST_ITEMS).join(', ')}${more > 0 ? `, and ${more} more` : ''}${changed}`;
            })],
        ['Memos', readMemos(store.read(MEMO_FILE) ?? '').map((memo) => {
                if (datesPassed(`${memo.key}\n${memo.value}`, memo.date, today))
                    passed.push(`the memo ${memo.key}`);
                return `${memo.key}: ${memo.value} (recorded ${memo.date})`;
            })],
        ['Projects', files(PROJECTS_FOLDER).map(({ name, text, changed, written }) => {
                const { goal, status, open } = readProject(text);
                if (open === 0 && datesPassed([name, goal, status].join('\n'), written, today))
                    passed.push(`the project ${name}`);
                return `${name}: goal ${goal || 'not set'}; status ${status || 'not set'}; ${open} open to-dos${changed}`;
            })],
        ['Logs', files(LOGS_FOLDER).map(({ name, text }) => {
                const entries = readLog(text);
                return entries.length === 0 ? `${name}: empty, so it is over` : `${name}: ${entries.length} entries, ${entries[0]?.at.slice(0, 10)} to ${entries.at(-1)?.at.slice(0, 10)}`;
            })],
    ];
    const blocks = sections.flatMap(([heading, lines]) => (lines.length === 0 ? [] : [`${heading}:\n${lines.map(line => `- ${line}`).join('\n')}`]));
    if (blocks.length === 0)
        return undefined;
    if (passed.length > 0)
        blocks.unshift(`Every date these name has passed, so each is over unless part of it still holds:\n${passed.map(line => `- ${line}`).join('\n')}`);
    const text = blocks.join('\n\n');
    return text.length <= MAX_CHARS ? text : `${text.slice(0, MAX_CHARS)}\n… (cut here; look up the rest with recall)`;
}
