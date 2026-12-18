/**
 * The record tools: quick reads and writes of fixed files in one user's
 * workspace, in the same turn and without a worker. They register in
 * the two hidden presets' scope only, so no other session ever sees them.
 * Results are plain text for the model; a failure is a normal result it can act on.
 * @module dsh-assisstant/host/records/tools
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { recordToolTitle } from "../../shared/record-tools.js";
import { local, validZone } from "../../shared/time.js";
import { addSchedule, deleteSchedule, editReminder, hasClockTime, invalidTiming, itemLine, reminderLine } from "./calendar.js";
import { LISTS_FOLDER, editList, readList } from "./lists.js";
import { LOGS_FOLDER, addLogEntry } from "./logs.js";
import { MAX_KEY_CHARS, MAX_VALUE_CHARS, MEMO_FILE, setMemo } from "./memos.js";
import { PERSONA_FIELDS, PERSONA_FILE, setPersonaField } from "./persona.js";
import { CALENDAR_FILE, PROFILE_FILE, TASKS_FILE } from "../../shared/files.js";
import { MAX_TASK_DETAIL, MODEL_TASK_STATUSES } from "../../shared/tasks.js";
import { BIRTHDAY_FIELD, PROFILE_FIELDS, ZONE_FIELD, birthdayText, parseBirthday, setProfileField } from "./profile.js";
import { PROJECTS_FOLDER, editProject } from "./projects.js";
import { RECALL_KINDS, recall } from "./recall.js";
import { editTasks, openTasksText, taskLine } from "./tasks.js";
import { namedFile } from "./store.js";
/** Tools only the assistant conversation has: deleting a whole record, what it knows about them, how it talks, and the task board. */
export const ASSISTANT_ONLY_TOOLS = ['record_delete', 'profile_set', 'persona_set', 'task_set'];
const OUTPUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
        ok: { type: 'boolean', required: true },
        message: { type: 'string', required: true },
    },
};
const OUTPUT = {
    schema: OUTPUT_SCHEMA,
    render: (_args, value) => [{ type: 'text', text: value.message }],
};
const DATE_HINT = 'YYYY-MM-DD, their local date';
const TIME_HINT = 'HH:MM, 24-hour, their local time';
const KIND = {
    type: 'string',
    enum: ['DDL', '日程', '项目'],
    description: 'DDL: to finish or hand in by a time. 日程: happens at a time. 项目: a project\'s due date. When nothing points either way, DDL.',
};
const WEEKDAYS = {
    type: 'array',
    items: { type: 'integer' },
    description: 'For weekly: the days, 1 (Monday) to 7 (Sunday). Omit to use the weekday of `date`.',
};
const REPEAT_NAMES = ['daily', 'weekly', 'monthly', 'yearly'];
const TIME_ZONE = {
    type: 'string',
    description: 'An IANA zone such as Asia/Tokyo, only when the date and time given are in another zone than theirs now (a meeting where they will be travelling). A repeat ignores it.',
};
const REMINDER_CHANGES = {
    minutes_before: { type: 'integer', description: 'How many minutes before the item starts (before each time, for a repeat; before its 00:00 when it has no time).' },
    date: { type: 'string', description: `Or a fixed moment: ${DATE_HINT}, with time. Not for a repeating item.` },
    time: { type: 'string', description: `With date: ${TIME_HINT}.` },
    text: { type: 'string', description: 'What they read then, in their language: a short chat message in plain text, without Markdown; wrap a list or steps that must stay in one message in <keep> and </keep>.' },
    wechat: { type: 'boolean', description: 'true to send it on WeChat as well as in the app.' },
    through_quiet: { type: 'boolean', description: 'true only when the user asked to be reminded at exactly this moment inside their quiet hours.' },
};
const REMINDER = {
    type: 'object',
    additionalProperties: false,
    properties: { ...REMINDER_CHANGES, text: { ...REMINDER_CHANGES.text, required: true } },
};
/** @returns the reminder's fields under their own names. */
function reminderInput(args) {
    return { minutesBefore: args.minutes_before, date: args.date, time: args.time, text: args.text, wechat: args.wechat, throughQuiet: args.through_quiet };
}
/** @returns what a reminder's checks need of the call. */
function reminderContext(target, now, zone) {
    return { now, zone, chat: target.chat === true, fromUser: target.fromUser === true, quiet: target.assistant };
}
/** @returns a reminder tool's outcome as its result, writing the file when it worked. */
function reminderResult(target, result, done) {
    if (!result.ok)
        return { ok: false, message: result.message };
    target.store.write(CALENDAR_FILE, result.text);
    const reminder = result.reminder === undefined ? '' : ` #${result.reminder.id}`;
    return { ok: true, message: sentences(`${done}${reminder} on ${itemLine(result.item, target.zone)}.`, result.sentence ?? '') };
}
/** @returns a pending-call card with a plain title; the user reads it in the conversation. */
export function card(title, kind = 'other') {
    return { card: 'generic', title, kind };
}
/** @returns the sentences joined, leaving out empty ones. */
function sentences(...parts) {
    return parts.filter(part => part !== '').join(' ');
}
/**
 * Build the tools a role has.
 * @param role - `assistant` has them all; `worker` has all but {@link ASSISTANT_ONLY_TOOLS}.
 * @param deps - the target, settings, and reminder service.
 * @returns tool definitions to register in the preset's scope.
 */
export function recordTools(role, deps) {
    const run = async (exec, body) => {
        const target = deps.target(exec.agent);
        if (target === undefined)
            return { ok: false, message: 'This user has no workspace, so nothing was recorded.' };
        try {
            return await body(target, Date.now());
        }
        catch (error) {
            return { ok: false, message: `It did not work: ${String(error)}` };
        }
    };
    /** @returns the zone a call's times are in, or why its `time_zone` cannot be used. */
    const callZone = (target, given) => {
        if (given === undefined || given.trim() === '')
            return target.zone;
        return validZone(given.trim()) ?? { message: `"${given}" is not a time zone: use an IANA name such as Asia/Tokyo.` };
    };
    const shared = [
        defineTool({
            name: 'add_schedule',
            description: 'Record one thing on their schedule: a deadline, an appointment, something that repeats, or a to-do with no date. '
                + 'The host converts the time. Give its reminders here too, as they should read them; an item without reminders gets none. '
                + 'To change an item use replace_id with the complete replacement and its reminders. The old item stays intact if validation fails.',
            parameters: {
                replace_id: { type: 'string', description: 'Only when replacing an item. Supply its exact #id and all reminders, including an explicit empty array for none.' },
                title: { type: 'string', required: true, description: 'A few words in their words, such as 看牙医: what shows on the calendar. No dates, times, or details in it; those go in description.' },
                kind: { ...KIND, required: true },
                date: { type: 'string', description: `The date, ${DATE_HINT}. Omit for a to-do with no date. For a repeat: the first day it may fall on (today when it starts now); it also fixes the weekday, or the day of the month or year, unless weekdays are given.` },
                time: { type: 'string', description: `${TIME_HINT}. Omit when no time was given. For a repeat: when each time starts.` },
                end_date: { type: 'string', description: 'Last day of something spanning days. For a repeat: the last day it may fall on; omit when it goes on with no end.' },
                end_time: { type: 'string', description: 'When it ends. For a repeat: when each time ends; one earlier than time ends the next day.' },
                repeat: { type: 'string', enum: REPEAT_NAMES, description: 'How it repeats: every day, week, month, or year.' },
                weekdays: WEEKDAYS,
                description: { type: 'string', description: 'What the title leaves out, in their words: place and address, people, what to bring, booking numbers, a rough time such as 下午. One line, at most 500 characters. Omit when there is nothing more.' },
                reminders: { type: 'array', items: REMINDER, description: 'Its reminders. Leave out only when they said not to be reminded, or it has no time to be reminded of.' },
                time_zone: TIME_ZONE,
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('add_schedule', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                const zone = callZone(target, args.time_zone);
                if (typeof zone !== 'string')
                    return { ok: false, message: zone.message };
                if (args.replace_id !== undefined && !Array.isArray(args.reminders))
                    return { ok: false, message: 'Include all reminders with a replacement. Give [] only for an item with no reminders.' };
                const result = addSchedule(target.store.readForChange(CALENDAR_FILE), {
                    replaceId: args.replace_id,
                    title: args.title,
                    kind: args.kind,
                    description: args.description,
                    date: args.date,
                    time: args.time,
                    endDate: args.end_date,
                    endTime: args.end_time,
                    repeat: args.repeat,
                    weekdays: args.weekdays,
                }, (args.reminders ?? []).map(reminderInput), reminderContext(target, now, zone));
                if (!result.ok)
                    return { ok: false, message: result.message };
                target.store.write(CALENDAR_FILE, result.text);
                const { item } = result;
                const lead = target.assistant.reminderLeadMinutes;
                const none = item.reminders.length > 0 || !hasClockTime(item, target.zone) ? '' : `It has no reminder yet; they usually want one ${lead} minutes before: add it with add_schedule_reminder unless they said not to.`;
                return { ok: true, message: sentences(`Recorded: ${itemLine(item, target.zone)}.`, ...(result.sentences ?? []), none) };
            }),
        }),
        defineTool({
            name: 'delete_schedule',
            description: 'Delete one item from their schedule, with its reminders: it is done, cancelled or no longer wanted. '
                + 'For a change, use add_schedule with replace_id instead.',
            parameters: {
                match: { type: 'string', required: true, description: 'The item\'s #id, or its title.' },
                on: { type: 'string', description: `A date the item falls on, ${DATE_HINT}, to tell same-named items apart.` },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('delete_schedule', args)),
            execute: (args, exec) => run(exec, (target) => {
                const result = deleteSchedule(target.store.readForChange(CALENDAR_FILE), args.match, args.on, target.zone);
                if (!result.ok)
                    return { ok: false, message: result.message };
                target.store.write(CALENDAR_FILE, result.text);
                const { item } = result;
                const reminders = item.reminders.length === 0 ? 'It had no reminders.' : `Its reminders went with it:\n${item.reminders.map(reminder => `- ${reminderLine(item, reminder, target.zone)}`).join('\n')}`;
                return { ok: true, message: `Deleted: ${itemLine(item, target.zone)}. ${reminders}` };
            }),
        }),
        defineTool({
            name: 'add_schedule_reminder',
            description: 'Add a reminder to one item of their schedule. Write the text they will read at that time, in their language; the host sends it then, word for word, in the app, and on WeChat too when wechat is true.',
            parameters: {
                schedule: { type: 'string', required: true, description: 'The item\'s #id, or its title.' },
                on: { type: 'string', description: `A date the item falls on, ${DATE_HINT}, to tell same-named items apart.` },
                ...REMINDER.properties,
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('add_schedule_reminder', args)),
            execute: (args, exec) => run(exec, (target, now) => reminderResult(target, editReminder(target.store.readForChange(CALENDAR_FILE), { action: 'add', schedule: args.schedule, on: args.on, input: reminderInput(args) }, reminderContext(target, now, target.zone)), 'Reminder set')),
        }),
        defineTool({
            name: 'update_schedule_reminder',
            description: 'Change one reminder: its time, its text, or whether it also goes to WeChat. What is not given stays.',
            parameters: {
                reminder: { type: 'string', required: true, description: 'The reminder\'s #id, from the schedule view.' },
                ...REMINDER_CHANGES,
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('update_schedule_reminder', args)),
            execute: (args, exec) => run(exec, (target, now) => reminderResult(target, editReminder(target.store.readForChange(CALENDAR_FILE), { action: 'update', reminder: args.reminder, input: reminderInput(args) }, reminderContext(target, now, target.zone)), 'Reminder changed')),
        }),
        defineTool({
            name: 'delete_schedule_reminder',
            description: 'Delete one reminder; its item stays.',
            parameters: {
                reminder: { type: 'string', required: true, description: 'The reminder\'s #id, from the schedule view.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('delete_schedule_reminder', args)),
            execute: (args, exec) => run(exec, (target, now) => reminderResult(target, editReminder(target.store.readForChange(CALENDAR_FILE), { action: 'delete', reminder: args.reminder }, reminderContext(target, now, target.zone)), 'Reminder deleted')),
        }),
        defineTool({
            name: 'list_update',
            description: 'Add to, tick off, or clean up a named list of like things: 买菜, 要带的东西, 想看的电影. The list is created when new.',
            parameters: {
                list: { type: 'string', required: true, description: 'The list\'s short name.' },
                add: { type: 'array', items: { type: 'string' }, description: 'Items to add.' },
                check: { type: 'array', items: { type: 'string' }, description: 'Items that are done.' },
                uncheck: { type: 'array', items: { type: 'string' }, description: 'Items ticked by mistake.' },
                remove: { type: 'array', items: { type: 'string' }, description: 'Items to take off the list.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('list_update', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                if (args.list.trim() === '')
                    return { ok: false, message: 'A list needs a name.' };
                const path = namedFile(LISTS_FOLDER, args.list);
                const { text, missing } = editList(target.store.readForChange(path), args.list.trim(), args, local(now, target.zone).iso);
                target.store.write(path, text);
                const { open } = readList(text);
                return {
                    ok: true,
                    message: sentences(`List "${args.list}" has ${open.length} open${open.length === 0 ? '' : `: ${open.join(', ')}`}.`, missing.length === 0 ? '' : `Not found: ${missing.join(', ')}.`),
                };
            }),
        }),
        defineTool({
            name: 'memo_set',
            description: 'Remember one fact to look up later, a new value replacing the old: 钥匙放哪, 王阿姨电话, 孩子鞋码, 医生嘱咐. An empty value deletes it.',
            parameters: {
                key: { type: 'string', required: true, description: 'A short name for the fact.' },
                value: { type: 'string', required: true, description: 'The fact in their words; empty deletes it.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('memo_set', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                if (args.key.trim() === '' || args.key.length > MAX_KEY_CHARS)
                    return { ok: false, message: `A memo needs a name of at most ${MAX_KEY_CHARS} characters.` };
                if (args.value.length > MAX_VALUE_CHARS)
                    return { ok: false, message: `A memo holds at most ${MAX_VALUE_CHARS} characters. Hand longer content to a worker to save as a file.` };
                const { text, outcome } = setMemo(target.store.readForChange(MEMO_FILE), args.key, args.value, local(now, target.zone).iso);
                if (outcome === 'missing')
                    return { ok: false, message: `No memo is named "${args.key}".` };
                target.store.write(MEMO_FILE, text);
                return { ok: true, message: `${{ added: 'Recorded', replaced: 'Updated', deleted: 'Deleted' }[outcome]} memo "${args.key}".` };
            }),
        }),
        defineTool({
            name: 'log_add',
            description: 'Add a dated entry to a named log whose history matters: 血压, 体重, 记账, 吃药打卡. The current time is used unless given.',
            parameters: {
                log: { type: 'string', required: true, description: 'The log\'s short name.' },
                text: { type: 'string', required: true, description: 'The entry in their words.' },
                date: { type: 'string', description: `When it happened if not now, ${DATE_HINT}.` },
                time: { type: 'string', description: `${TIME_HINT}.` },
                replace_last: { type: 'boolean', description: 'true replaces the latest entry, when they correct it.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('log_add', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                if (args.log.trim() === '' || args.text.trim() === '')
                    return { ok: false, message: 'A log entry needs a log name and some text.' };
                const invalid = invalidTiming({ date: args.date, time: args.time });
                if (invalid !== undefined)
                    return { ok: false, message: invalid };
                const current = local(now, target.zone);
                const at = `${args.date ?? current.iso} ${args.time ?? (args.date === undefined ? current.time : '12:00')}`;
                const path = namedFile(LOGS_FOLDER, args.log);
                target.store.write(path, addLogEntry(target.store.readForChange(path), args.log.trim(), { at, text: args.text }, args.replace_last === true));
                return { ok: true, message: `Added to "${args.log}": ${at} ${args.text}.` };
            }),
        }),
        defineTool({
            name: 'project_update',
            description: 'Quick edits of a long-running matter\'s file: its goal and status, its to-dos, a dated note, all in English; what no longer holds goes with the remove fields. Created when new. Planning and long documents go to a worker.',
            parameters: {
                project: { type: 'string', required: true, description: 'The project\'s short name.' },
                goal: { type: 'string', description: 'The new goal.' },
                status: { type: 'string', description: 'The new status.' },
                add_todo: { type: 'array', items: { type: 'string' }, description: 'To-dos to add.' },
                check_todo: { type: 'array', items: { type: 'string' }, description: 'To-dos that are done.' },
                remove_todo: { type: 'array', items: { type: 'string' }, description: 'To-dos, done or not, to take out for good.' },
                note: { type: 'string', description: 'A note to add under today\'s date.' },
                remove_note: { type: 'array', items: { type: 'string' }, description: 'Notes to take out for good, each by its words or its date.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('project_update', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                if (args.project.trim() === '')
                    return { ok: false, message: 'A project needs a name.' };
                const path = namedFile(PROJECTS_FOLDER, args.project);
                const { text, missing } = editProject(target.store.readForChange(path), args.project.trim(), {
                    goal: args.goal,
                    status: args.status,
                    addTodo: args.add_todo,
                    checkTodo: args.check_todo,
                    removeTodo: args.remove_todo,
                    note: args.note,
                    removeNote: args.remove_note,
                }, local(now, target.zone).iso);
                target.store.write(path, text);
                return { ok: true, message: sentences(`Project "${args.project}" updated.`, missing.length === 0 ? '' : `Not found: ${missing.join(', ')}.`) };
            }),
        }),
        defineTool({
            name: 'recall',
            description: 'Look up what is recorded: the schedule beyond this week, lists, memos, logs, projects. With keywords and no kind, it searches them all.',
            parameters: {
                kind: { type: 'string', enum: RECALL_KINDS, description: 'One category; omit to search them all.' },
                name: { type: 'string', description: 'A list\'s, log\'s, or project\'s name.' },
                query: { type: 'string', description: 'Keywords, separated by spaces; a line must contain them all.' },
                from: { type: 'string', description: `First date for the schedule and logs, ${DATE_HINT}.` },
                to: { type: 'string', description: 'Last date for the schedule and logs.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('recall', args), 'read'),
            execute: (args, exec) => run(exec, (target, now) => {
                const invalid = invalidTiming({ date: args.from, endDate: args.to });
                if (invalid !== undefined)
                    return { ok: false, message: invalid };
                return {
                    ok: true,
                    message: recall(target.store, { kind: args.kind, name: args.name, query: args.query, from: args.from, to: args.to }, target.zone, now),
                };
            }),
        }),
    ];
    if (role === 'worker')
        return shared;
    return [
        ...shared,
        defineTool({
            name: 'record_delete',
            description: 'Delete a whole list, log, or project record for good: when the user no longer wants it, or when it is over and you are tidying. A project\'s documents folder stays. Other things go with their own tools: schedule items with calendar_update remove, a memo with an empty memo_set.',
            parameters: {
                kind: { type: 'string', required: true, enum: ['list', 'log', 'project'], description: 'What it is.' },
                name: { type: 'string', required: true, description: 'Its exact name.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('record_delete', args)),
            execute: (args, exec) => run(exec, (target) => {
                const folder = { list: LISTS_FOLDER, log: LOGS_FOLDER, project: PROJECTS_FOLDER }[args.kind];
                const path = namedFile(folder, args.name);
                if (args.name.trim() === '' || target.store.readForChange(path) === undefined) {
                    const names = target.store.names(folder);
                    return { ok: false, message: `No ${args.kind} is named "${args.name}".${names.length === 0 ? '' : ` There are: ${names.join(', ')}.`}` };
                }
                target.store.remove(path);
                return { ok: true, message: `The ${args.kind} "${args.name.trim()}" is deleted.` };
            }),
        }),
        defineTool({
            name: 'profile_set',
            description: 'Record a lasting fact about the user that you should always know. It shows in every turn, so keep it short; do not announce it.',
            parameters: {
                field: { type: 'string', required: true, enum: PROFILE_FIELDS, description: 'Where the fact belongs.' },
                value: { type: 'string', required: true, description: 'The fact in a few English words, or the whole new line when replacing. Keep names and words they want used exactly as they wrote them. Time zone takes exactly one IANA name, such as Asia/Shanghai. Birthday takes their date as MM-DD, or YYYY-MM-DD when they gave the year, and an empty value removes it.' },
                mode: { type: 'string', enum: ['add', 'replace'], description: 'add (default) keeps what is there; replace overwrites the line, to correct, remove, or condense it.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('profile_set', args)),
            execute: (args, exec) => run(exec, (target) => {
                const limit = deps.settings(exec.agent).profileMaxChars;
                const zone = args.field === ZONE_FIELD;
                if (zone && validZone(args.value.trim()) === undefined)
                    return { ok: false, message: `"${args.value}" is not a time zone, so nothing was recorded. Use one IANA name, such as Asia/Shanghai or America/New_York.` };
                // A birthday is one date, kept in one form; an empty value removes it.
                const birthdayField = args.field === BIRTHDAY_FIELD;
                const birthday = birthdayField && args.value.trim() !== '' ? parseBirthday(args.value) : undefined;
                if (birthdayField && args.value.trim() !== '' && birthday === undefined)
                    return { ok: false, message: `"${args.value}" is not a date, so nothing was recorded. Use MM-DD, such as 03-08, or YYYY-MM-DD when you know the year.` };
                const value = zone ? args.value.trim() : birthday === undefined ? args.value : birthdayText(birthday);
                const text = setProfileField(target.store.readForChange(PROFILE_FILE), args.field, birthdayField ? value.trim() : value, args.mode === 'replace' || zone || birthdayField ? 'replace' : 'add');
                if (text.length > limit)
                    return { ok: false, message: `That would take the profile over its limit of ${limit} characters, so nothing was recorded. Shorten other lines with replace first.` };
                target.store.write(PROFILE_FILE, text);
                if (zone)
                    return { ok: true, message: `Time zone is now ${args.value.trim()}; every time follows it from now on.` };
                if (birthdayField)
                    return { ok: true, message: birthday === undefined ? 'Birthday removed.' : `Birthday is now ${birthdayText(birthday)}.` };
                return { ok: true, message: `Recorded under ${args.field}.` };
            }),
        }),
        defineTool({
            name: 'persona_set',
            description: 'Change one adjustable part of how you talk to them, on clear evidence. The change log is written for you; the fixed core cannot change.',
            parameters: {
                field: { type: 'string', required: true, enum: PERSONA_FIELDS, description: 'The part to change.' },
                value: { type: 'string', required: true, description: 'Its new value, in English.' },
                evidence: { type: 'string', required: true, description: 'What they said or the signal you saw at least twice, in English.' },
                requested: { type: 'boolean', description: 'true only when they asked for this themselves; the cooldown then does not apply.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('persona_set', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                const settings = deps.settings(exec.agent);
                const result = setPersonaField(target.store.readForChange(PERSONA_FILE), args.field, args.value, args.evidence, local(now, target.zone).iso, {
                    selfCorrect: settings.personaSelfCorrect,
                    cooldownHours: settings.personaCooldownHours,
                    maxChars: settings.personaMaxChars,
                    changedAt: target.store.mtime(PERSONA_FILE),
                    now,
                    requested: args.requested === true,
                });
                if (!result.ok)
                    return { ok: false, message: result.message };
                target.store.write(PERSONA_FILE, result.text);
                return { ok: true, message: `Adjusted ${args.field}.` };
            }),
        }),
        defineTool({
            name: 'task_set',
            description: 'Keep the task board the user reads: the work you hand to workers and what each is doing. '
                + 'Add a task when you plan or hand out work, and give it the worker that has it: from then on the host keeps its status, '
                + 'working while the worker works, done or failed when it ends. Change its title or detail as it moves, and remove one only when it is dropped before it is done. '
                + 'Leave finished tasks to the user. The host handles retention of completed tasks.',
            parameters: {
                action: { type: 'string', required: true, enum: ['add', 'change', 'remove'], description: 'add: a new task. change: new status, detail, title, or worker, given below. remove: dropped before it was done.' },
                match: { type: 'string', description: 'For change and remove: the task\'s id, such as #a1b2, or its title.' },
                title: { type: 'string', description: 'Short, in the user\'s language and words.' },
                detail: { type: 'string', description: `What it is, what the worker is doing, and how it stands, in plain words in the user's language; it replaces the old detail. At most ${MAX_TASK_DETAIL} characters.` },
                status: { type: 'string', enum: MODEL_TASK_STATUSES, description: 'todo: back to not started, such as a failed task you will hand out again later. Working, done, and failed follow the worker by themselves.' },
                worker: { type: 'string', description: 'The session id of the worker that has it, from delegate\'s result; an empty string clears it.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('task_set', args)),
            execute: (args, exec) => run(exec, (target, now) => {
                const action = args.action;
                const result = editTasks(target.store.readForChange(TASKS_FILE), {
                    action,
                    match: args.match,
                    title: args.title,
                    detail: args.detail,
                    status: args.status === 'todo' ? 'todo' : undefined,
                    worker: args.worker,
                }, now, undefined, worker => deps.workState?.(worker));
                if (!result.ok)
                    return { ok: false, message: result.message };
                target.store.write(TASKS_FILE, result.text);
                const verb = { add: 'Added', change: 'Changed', remove: 'Removed' }[action];
                return {
                    ok: true,
                    message: sentences(`${verb}: ${taskLine(result.task)}.`, result.cut ? `The detail was cut to ${MAX_TASK_DETAIL} characters.` : '', openTasksText(result.text)),
                };
            }),
        }),
    ];
}
