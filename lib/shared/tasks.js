/**
 * Versioned task board shared by the host and the conversation views.
 * The assistant supplies the wording and worker. The host follows that
 * worker's lifecycle and stores timestamps as UTC epoch milliseconds.
 * @module dsh-assisstant/shared/tasks
 */
/** The statuses the assistant may set; the others follow the task's worker. */
export const MODEL_TASK_STATUSES = ['todo'];
/** The longest detail a task keeps, in characters. */
export const MAX_TASK_DETAIL = 600;
const VERSION = 1;
const STATUSES = ['working', 'todo', 'error', 'done', 'archived'];
const ID = /^[a-z0-9]{4}$/u;
/** Keep the user's wording on one line. */
export function taskTitle(text) {
    return text.replace(/\s+/gu, ' ').trim();
}
/** @returns the detail's lines, trimmed, blank ones dropped, cut to the limit. */
export function taskDetail(text) {
    const lines = text.split('\n').map(line => line.trim()).filter(line => line !== '');
    const joined = lines.join('\n');
    return [...joined].length <= MAX_TASK_DETAIL ? joined : `${[...joined].slice(0, MAX_TASK_DETAIL - 1).join('')}…`;
}
function validTask(value) {
    if (!value || typeof value !== 'object')
        return false;
    const task = value;
    return typeof task.id === 'string' && ID.test(task.id)
        && typeof task.title === 'string' && task.title.trim() !== ''
        && typeof task.detail === 'string'
        && task.status !== undefined && STATUSES.includes(task.status)
        && typeof task.at === 'number' && Number.isSafeInteger(task.at) && Number.isFinite(new Date(task.at).getTime())
        && (task.worker === undefined || (typeof task.worker === 'string' && task.worker.trim() !== ''))
        && (task.failed === undefined || (task.failed === true && task.status === 'archived' && !task.ignored))
        && (task.ignored === undefined || (task.ignored === true && (task.status === 'done' || task.status === 'archived')))
        && Object.keys(task).every(key => ['id', 'title', 'detail', 'status', 'at', 'worker', 'failed', 'ignored'].includes(key));
}
/** A missing file starts empty. An invalid or newer file must never be overwritten. */
export function decodeTasks(text) {
    if (text === undefined)
        return [];
    try {
        const data = JSON.parse(text);
        if (data?.version !== VERSION || !Array.isArray(data.items)
            || Object.keys(data).some(key => key !== 'version' && key !== 'items'))
            return;
        const ids = new Set();
        for (const task of data.items) {
            if (!validTask(task) || ids.has(task.id))
                return;
            ids.add(task.id);
        }
        return data.items;
    }
    catch {
        return undefined;
    }
}
/** Display-only callers can still render the conversation when the file is damaged. */
export function parseTasks(text) {
    return decodeTasks(text) ?? [];
}
export function writeTasks(tasks) {
    const items = [...tasks].sort((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || b.at - a.at);
    return JSON.stringify({ version: VERSION, items }, null, 2) + '\n';
}
/**
 * @param taken - the ids in use.
 * @param random - a source of numbers in [0, 1).
 * @returns a new id, four lowercase letters and digits.
 */
export function newTaskId(taken, random = Math.random) {
    for (;;) {
        const id = Array.from({ length: 4 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(random() * 36)]).join('');
        if (!taken.has(id))
            return id;
    }
}
/** @returns the id a reference names ("#a1b2" or "a1b2"), or undefined when it names none. */
export function taskIdOf(reference) {
    const id = reference.trim().replace(/^#/u, '').toLowerCase();
    return ID.test(id) ? id : undefined;
}
