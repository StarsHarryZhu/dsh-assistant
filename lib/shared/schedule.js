/**
 * The task board's calendar: the schedule placed on the days of one month, in
 * the user's zone. One-off items show on every day they span, repeating ones on
 * every day their rule falls on, and nothing shows outside the calendar's window.
 * @module dsh-assisstant/shared/schedule
 */
import { isAllDay, occurrenceEnd, occursOn, repeatText } from "./ddl.js";
import { addDays, local } from "./time.js";
/** @returns "YYYY-MM" of a month that many months away. */
export function addMonths(month, months) {
    const [year, number] = month.split('-').map(Number);
    const index = year * 12 + number - 1 + months;
    return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
}
/** @returns the ISO weekday of a date, Monday 1 through Sunday 7. */
function weekday(iso) {
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
}
/** @returns one item's sort key within a day: whole-day ones first, then by time. */
function order(item) {
    return item.time === undefined ? '' : item.time;
}
/**
 * Place the schedule on the weeks of one month, Monday first.
 * @param entries - the parsed `ddl.md`.
 * @param month - "YYYY-MM".
 * @param window - the days the calendar may show, `from` inclusive and `to` exclusive.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the weeks, each of seven days.
 */
export function monthGrid(entries, month, window, now, zone) {
    const first = `${month}-01`;
    const next = `${addMonths(month, 1)}-01`;
    const start = addDays(first, 1 - weekday(first));
    const end = addDays(next, (8 - weekday(next)) % 7);
    const today = local(now, zone).iso;
    const days = new Map();
    for (let iso = start; iso < end; iso = addDays(iso, 1))
        days.set(iso, []);
    const shown = (iso) => (iso >= window.from && iso < window.to ? days.get(iso) : undefined);
    for (const entry of entries) {
        if (entry.repeat !== undefined) {
            const { time, endTime } = entry.repeat;
            // An end before the start is on the next day, so only its start is shown.
            const sameDay = time !== undefined && endTime !== undefined && endTime > time;
            for (const [iso] of days) {
                if (!occursOn(entry.repeat, iso))
                    continue;
                shown(iso)?.push({
                    kind: entry.kind,
                    title: entry.title,
                    ...(entry.description === undefined ? {} : { description: entry.description }),
                    ...(time === undefined ? {} : { time }),
                    ...(sameDay ? { end: endTime } : {}),
                    repeat: repeatText(entry.repeat),
                    done: false,
                    past: occurrenceEnd(entry.repeat, iso, zone) < now,
                    continued: false,
                });
            }
            continue;
        }
        if (entry.start === undefined)
            continue;
        const from = local(entry.start, zone);
        const to = local(entry.end ?? entry.start, zone);
        const allDay = isAllDay(entry, zone);
        const past = (entry.end ?? entry.start) < now;
        for (let iso = from.iso < start ? start : from.iso; iso <= to.iso && iso < end; iso = addDays(iso, 1)) {
            const continued = iso !== from.iso;
            shown(iso)?.push({
                kind: entry.kind,
                title: entry.title,
                ...(entry.description === undefined ? {} : { description: entry.description }),
                ...(allDay || continued ? {} : { time: from.time }),
                ...(!allDay && !continued && entry.end !== undefined && to.iso === from.iso && to.time > from.time ? { end: to.time } : {}),
                ...(!continued && to.iso !== from.iso ? { until: allDay ? to.short : `${to.short} ${to.time}` } : {}),
                done: entry.done === true,
                past,
                continued,
            });
        }
    }
    const weeks = [];
    for (const [iso, items] of days) {
        if (weekday(iso) === 1)
            weeks.push([]);
        items.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
        weeks[weeks.length - 1].push({ iso, day: Number(iso.slice(8)), inMonth: iso >= first && iso < next, today: iso === today, items });
    }
    return weeks;
}
/**
 * @param entries - the parsed `ddl.md`.
 * @returns the items without a date, open ones first.
 */
export function undatedItems(entries) {
    return entries
        .filter(entry => entry.start === undefined && entry.repeat === undefined)
        .sort((a, b) => Number(a.done) - Number(b.done));
}
