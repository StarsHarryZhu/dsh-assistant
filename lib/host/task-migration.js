/** Read the old Markdown board only during migration. Keep the source until every task is verified. */
import { linkSync, lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { OLD_TASKS_FILE, TASKS_FILE } from "../shared/files.js";
import { writeTasks } from "../shared/tasks.js";
import { readOptionalText } from "./files.js";
import { workspaceStore } from "./records/store.js";
import { tasksForChange } from "./records/tasks.js";
const SECTIONS = new Map([
    ['工作中', 'working'], ['未开始', 'todo'], ['报错', 'error'], ['已完成', 'done'], ['已归档', 'archived'],
]);
const ROW = /^- \[#([a-z0-9]{4})\] (.+?)(?: · (?:员工|小帮手) (\S+))? · (更新|完成|报错|忽视) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/u;
/** Refuse ambiguous input rather than silently dropping a row during a one-time conversion. */
export function legacyTasks(text) {
    const tasks = [];
    const ids = new Set();
    let status;
    let current;
    for (const [index, line] of text.split(/\r?\n/u).entries()) {
        const raw = line.trimEnd();
        if (!raw || raw === '# 任务' || /^> (?:助理|小帮手)维护/u.test(raw))
            continue;
        if (current && raw.startsWith('  ')) {
            current.detail += (current.detail ? '\n' : '') + raw.slice(2);
            continue;
        }
        current = undefined;
        if (raw.startsWith('## ')) {
            status = SECTIONS.get(raw.slice(3).trim());
            if (status)
                continue;
        }
        const invalid = () => new Error('Cannot migrate tasks.md at line ' + (index + 1) + '. Check the format and duplicate IDs.');
        const match = ROW.exec(raw);
        if (!status || !match)
            throw invalid();
        const [, id, title, worker, word, time] = match;
        const expected = status === 'error' ? ['报错'] : status === 'done' ? ['完成', '忽视']
            : status === 'archived' ? ['完成', '报错', '忽视'] : ['更新'];
        const at = Date.parse(time + ':00Z');
        if (!word || !expected.includes(word) || !id || ids.has(id) || !title?.trim() || !Number.isFinite(at)
            || new Date(at).toISOString().slice(0, 16) !== time)
            throw invalid();
        ids.add(id);
        current = {
            id, title, status, at, detail: '',
            ...(worker ? { worker } : {}),
            ...(status === 'archived' && word === '报错' ? { failed: true } : {}),
            ...((status === 'done' || status === 'archived') && word === '忽视' ? { ignored: true } : {}),
        };
        tasks.push(current);
    }
    return tasks;
}
/** Independent of the older folder-layout flag. Also runs on newly imported workspaces. */
export function migrateTasks(cwd) {
    const store = workspaceStore(cwd);
    const source = join(store.root, OLD_TASKS_FILE);
    const backup = source + '.migrated';
    const target = join(store.root, TASKS_FILE);
    const old = lstatSync(source, { throwIfNoEntry: false });
    if (!old)
        return;
    const saved = lstatSync(backup, { throwIfNoEntry: false });
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (!old.isFile() || (existing && !existing.isFile()) || (saved && (saved.ino !== old.ino || saved.dev !== old.dev))) {
        throw new Error('Cannot migrate tasks.md. Check for a conflicting file or link.');
    }
    const text = readOptionalText(source);
    if (text === undefined)
        return;
    const records = legacyTasks(text);
    const kept = tasksForChange(readOptionalText(target));
    const byId = new Map(kept.map(task => [task.id, task]));
    for (const task of records) {
        const other = byId.get(task.id);
        if (!other)
            kept.push(task);
        else if (!isDeepStrictEqual(other, task))
            throw new Error('Conflicting task #' + task.id + ' in tasks.md and tasks.json.');
    }
    // A retry after interruption may already have the complete JSON or even the backup link.
    const next = writeTasks(kept);
    if (!existing || byId.size !== kept.length)
        store.write(TASKS_FILE, next);
    const written = readOptionalText(target);
    if (written === undefined || writeTasks(tasksForChange(written)) !== next)
        throw new Error('Cannot verify the migrated tasks.json.');
    if (!saved)
        linkSync(source, backup);
    unlinkSync(source);
}
