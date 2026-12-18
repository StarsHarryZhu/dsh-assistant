/**
 * `schedule.json`: the user's schedule, repeating items, and undated to-dos, each
 * with the reminders the assistant wrote for it. Pure: text in, items out, and
 * back. Only the schedule tools write it (host/records/calendar.ts); the host
 * reads it for the assistant's context, `/ddl`, the daily brief, and the
 * reminders it sends, and the task board's page for its calendar.
 * @module dsh-assisstant/shared/schedule-store
 */
/** The format's version, written into the file. */
export const SCHEDULE_VERSION = 1;
/** The same 30-day bound applies to files and tool arguments. */
export const MAX_MINUTES_BEFORE = 30 * 1440;
const RULES = new Set(['daily', 'weekly', 'monthly', 'yearly']);
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8_640_000_000_000_000;
const isText = (value) => typeof value === 'string' && value.trim() !== '';
/** @returns the repeat, or undefined when malformed. */
function readRepeat(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const { rule, time, endTime, from, until } = value;
    if (rule === undefined || rule === null || !RULES.has(rule.kind))
        return undefined;
    const clock = (field) => field === undefined || (typeof field === 'string' && CLOCK.test(field));
    const date = (field) => field === undefined || (typeof field === 'string' && DATE.test(field));
    if (!clock(time) || !clock(endTime) || !date(from) || !date(until))
        return undefined;
    // Each time ends after it starts (on the next day when the end is earlier), and the dates are in order.
    if (endTime !== undefined && (time === undefined || endTime === time))
        return undefined;
    if (from !== undefined && until !== undefined && until < from)
        return undefined;
    const day = (field, max) => Number.isInteger(field) && field >= 1 && field <= max;
    let read;
    if (rule.kind === 'daily')
        read = { kind: 'daily' };
    else if (rule.kind === 'weekly' && Array.isArray(rule.weekdays) && rule.weekdays.length > 0 && rule.weekdays.every(weekday => day(weekday, 7)))
        read = { kind: 'weekly', weekdays: [...new Set(rule.weekdays)].sort((a, b) => a - b) };
    else if (rule.kind === 'monthly' && day(rule.day, 31))
        read = { kind: 'monthly', day: rule.day };
    else if (rule.kind === 'yearly' && day(rule.month, 12) && day(rule.day, 31))
        read = { kind: 'yearly', month: rule.month, day: rule.day };
    if (read === undefined)
        return undefined;
    return {
        rule: read,
        ...(time === undefined ? {} : { time: time }),
        ...(endTime === undefined ? {} : { endTime: endTime }),
        ...(from === undefined ? {} : { from: from }),
        ...(until === undefined ? {} : { until: until }),
    };
}
/** @returns the reminder, or undefined when malformed. */
function readReminder(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    if (!isText(record.id) || !isText(record.text))
        return undefined;
    const before = Number.isInteger(record.minutesBefore) && record.minutesBefore >= 0 ? record.minutesBefore : undefined;
    if (before !== undefined && before > MAX_MINUTES_BEFORE)
        return undefined;
    const at = isNumber(record.at) ? record.at : undefined;
    if ((before === undefined) === (at === undefined))
        return undefined;
    return {
        id: record.id,
        ...(before === undefined ? {} : { minutesBefore: before }),
        ...(at === undefined ? {} : { at }),
        text: record.text,
        wechat: record.wechat === true,
        ...(record.throughQuiet === true ? { throughQuiet: true } : {}),
        ...(isNumber(record.sentAt) ? { sentAt: record.sentAt } : {}),
    };
}
/** @returns the item, or undefined when malformed. */
function readItem(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    if (!isText(record.id) || !isText(record.title) || !isText(record.kind))
        return undefined;
    const repeat = record.repeat === undefined ? undefined : readRepeat(record.repeat);
    if (record.repeat !== undefined && repeat === undefined)
        return undefined;
    const start = isNumber(record.start) && repeat === undefined ? record.start : undefined;
    const end = start !== undefined && isNumber(record.end) && record.end >= start ? record.end : undefined;
    const reminders = (Array.isArray(record.reminders) ? record.reminders : []).map(readReminder)
        .filter((reminder) => reminder !== undefined)
        // A fixed instant belongs to an item that does not repeat.
        .filter(reminder => repeat === undefined || reminder.at === undefined);
    return {
        id: record.id,
        title: record.title,
        kind: record.kind,
        // `note` is what earlier versions called it.
        ...(isText(record.description) ? { description: record.description } : isText(record.note) ? { description: record.note } : {}),
        ...(start === undefined ? {} : { start }),
        ...(end === undefined ? {} : { end }),
        ...(repeat === undefined ? {} : { repeat }),
        reminders,
    };
}
/**
 * Read `schedule.json`.
 * @param text - the file, undefined when absent.
 * @returns every well-formed item, a repeated id read once; anything else is skipped.
 */
export function parseSchedule(text) {
    if (text === undefined)
        return [];
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return [];
    }
    return scheduleItems(parsed);
}
/** Also used by the host to compare the original JSON to its decoded records before edits. */
export function scheduleItems(parsed) {
    const list = parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : [];
    const seen = new Set();
    return list.map(readItem).filter((item) => {
        if (item === undefined || seen.has(item.id))
            return false;
        seen.add(item.id);
        return true;
    });
}
/**
 * Write `schedule.json`: repeating items, then dated ones by time, then undated to-dos.
 * @param items - the items.
 * @returns the file's text.
 */
export function writeSchedule(items) {
    const rank = (item) => (item.repeat !== undefined ? 0 : item.start !== undefined ? 1 : 2);
    const sorted = [...items].sort((a, b) => rank(a) - rank(b) || (a.start ?? 0) - (b.start ?? 0));
    return `${JSON.stringify({ version: SCHEDULE_VERSION, items: sorted }, null, 2)}\n`;
}
/** @returns every id the items and their reminders use. */
export function scheduleIds(items) {
    return new Set(items.flatMap(item => [item.id, ...item.reminders.map(reminder => reminder.id)]));
}
