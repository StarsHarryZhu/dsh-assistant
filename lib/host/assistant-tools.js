/**
 * The assistant conversation's tools beyond its records: choosing whether a
 * turn's reply reaches the user's chat app, waking itself later, leaving itself
 * notes for later heartbeats, quiet hours,
 * the daily brief's time, and copying what came in from a chat out of the
 * inbox. They register in the assistant preset's scope only, so no other session
 * sees them, and return plain text for the model.
 * @module dsh-assisstant/host/assistant-tools
 */
import { join } from 'node:path';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { assistantSettings } from "../shared/settings.js";
import { SILENT_REPLY } from "../shared/silent.js";
import { recordToolTitle } from "../shared/record-tools.js";
import { offPeakFrom } from "../shared/peak.js";
import { local, zonedToUtc } from "../shared/time.js";
import { MAX_NOTES, MAX_NOTE_BEATS } from "./heartbeat.js";
import { copyFromInbox } from "./inbox.js";
import { MAX_OUTBOUND_FILES, outboundFiles, workspaceName } from "./outbound.js";
import { inDailyQuiet, quietSpanAt } from "./quiet.js";
import { invalidTiming } from "./records/calendar.js";
import { workspaceStore } from "./records/store.js";
import { card } from "./records/tools.js";
import { TEMP_DAYS, renderPng, weekSvg } from "./week-image.js";
import { CALENDAR_FILE, INBOX_FOLDER, TEMP_FOLDER, inAssistantFolder } from "../shared/files.js";
import { parseSchedule } from "../shared/schedule-store.js";
import { weekLayout } from "../shared/week-layout.js";
/** The furthest ahead a wake-up may be, in minutes. */
const MAX_WAKE_MINUTES = 30 * 24 * 60;
const MINUTE_MS = 60_000;
/** Longest note for a later heartbeat. */
const MAX_NOTE_CHARS = 2000;
/** The result shape every assistant tool shares: whether it worked, and plain text for the model. */
export const OUTPUT = {
    schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
            ok: { type: 'boolean', required: true },
            message: { type: 'string', required: true },
        },
    },
    render: (_args, value) => [{ type: 'text', text: value.message }],
};
/** How a reply bound for the chat app is written. */
const CHAT_FORMAT = 'Write it as a short chat message in plain text, without Markdown; wrap a list or steps that must stay in one message in <keep> and </keep>.';
const DATE_HINT = 'YYYY-MM-DD, their local date';
const TIME_HINT = 'HH:MM, 24-hour, their local time';
/** @returns the instant a wake-up asks for, or why it cannot be used. */
function wakeTime(args, now, zone) {
    if (args.minutes !== undefined) {
        if (!Number.isInteger(args.minutes) || args.minutes < 1)
            return 'minutes must be a whole number of at least 1.';
        if (args.minutes > MAX_WAKE_MINUTES)
            return 'A wake-up can be at most 30 days ahead. Longer plans belong in the schedule.';
        return now + args.minutes * MINUTE_MS;
    }
    if (args.time === undefined)
        return 'Give minutes, or a time with an optional date.';
    const invalid = invalidTiming({ date: args.date, time: args.time });
    if (invalid !== undefined)
        return invalid;
    const at = zonedToUtc(args.date ?? local(now, zone).iso, args.time, zone);
    if (at <= now)
        return 'That time has already passed.';
    if (at > now + MAX_WAKE_MINUTES * MINUTE_MS)
        return 'A wake-up can be at most 30 days ahead. Longer plans belong in the schedule.';
    return at;
}
/** @returns "11/05 14:40". */
function shortTime(ms, zone) {
    const at = local(ms, zone);
    return `${at.short} ${at.time}`;
}
/**
 * Build the assistant's tools.
 * @param deps - the service and how to read a call's assistant.
 * @returns tool definitions to register in the preset's scope.
 */
export function assistantTools(deps) {
    const clock = () => (deps.now ?? Date.now)();
    const run = async (exec, body) => {
        const agent = exec.agent;
        const person = deps.person(agent);
        if (person === undefined || agent === undefined)
            return { ok: false, message: 'This conversation has no assistant, so nothing was done.' };
        try {
            return await body(person, agent, clock());
        }
        catch (error) {
            return { ok: false, message: `It did not work: ${String(error)}` };
        }
    };
    /** A wake-up for work that waits for DeepSeek's off-peak hours. */
    const wakeOffPeak = (person, now, zone, args) => {
        const windows = deps.service.peakWindows(person);
        if (windows === undefined)
            return { ok: false, message: 'Waiting for off-peak hours is switched off in the settings: do it now.' };
        if (args.through_quiet === true)
            return { ok: false, message: 'off_peak and through_quiet do not go together: off_peak is for work that can wait.' };
        const asked = args.minutes !== undefined || args.time !== undefined;
        const from = asked ? wakeTime(args, now, zone) : now;
        if (typeof from === 'string')
            return { ok: false, message: from };
        const at = offPeakFrom(windows, from);
        if (!asked && at === now)
            return { ok: false, message: 'It is off-peak now: do it now instead of waiting.' };
        const added = deps.service.addWake(person, { at, reason: args.reason.trim(), throughQuiet: false, offPeak: true });
        if (added === undefined)
            return { ok: false, message: 'Too many wake-ups are waiting. Cancel some first.' };
        const span = quietSpanAt(assistantSettings(person), at, zone);
        return {
            ok: true,
            message: span === undefined
                ? `You will be woken at ${shortTime(at, zone)}${at === from ? '' : ', when DeepSeek\'s peak hours end'}.`
                : `The end of the peak hours falls in quiet hours, so you will be woken when they end, at ${shortTime(span.end, zone)}, or after the next peak hours if one is on then.`,
        };
    };
    return [
        defineTool({
            name: 'im_route',
            description: 'Choose whether your final reply in this turn also goes to the user\'s chat app (WeChat), and send files from the workspace with it. Automatic replies require an actual WeChat input in THIS turn. An earlier request never routes a reply. <keep> only controls splitting. '
                + 'Call this with send true for anything else they must see (a reminder, the daily brief, a worker\'s result, a question, a file), or with send false for app only. '
                + 'Normally write the reply after this call. When asked to choose for an existing reply, do not write it again.',
            parameters: {
                send: { type: 'boolean', required: true, description: 'true: the reply goes to the chat app too (in quiet hours it waits for their end, unless the user is talking to you or asked for this moment). false: it stays in the app only.' },
                files: {
                    type: 'array',
                    items: { type: 'string' },
                    description: `Only with send true: up to ${MAX_OUTBOUND_FILES} files in the workspace to send after the reply, by their path in the workspace (or by their full path in a standard workspace you took over). `
                        + 'List all files together. A new list replaces the previous one in this turn, [] clears it and omitting files keeps it. '
                        + 'Pictures (png, jpg, gif, webp, bmp) show as pictures, mp4 and mov as videos, anything else as a file to open; at most 100 MB each. Voice messages cannot be sent.',
                },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('im_route', args)),
            execute: (args, exec) => run(exec, (person, agent) => {
                const files = args.files ?? [];
                if (files.length > 0 && !args.send)
                    return { ok: false, message: 'Files go only with send true. Nothing was routed.' };
                let paths = [];
                if (files.length > 0) {
                    if (person.cwd === undefined)
                        return { ok: false, message: 'This assistant has no workspace, so no file can be sent.' };
                    const checked = outboundFiles(person.cwd, files, deps.service.takenOver(person).map(workspace => workspace.path));
                    if (!checked.ok)
                        return { ok: false, message: `${checked.message} Nothing was routed; call again with the files that can go.` };
                    paths = checked.paths;
                }
                const outcome = deps.service.routeChat(person, agent.session.id, args.send, args.files === undefined ? undefined : paths);
                if (deps.service.replies.current(agent.session.id)?.choosing
                    && (outcome.status === 'kept' || outcome.status === 'held' || outcome.status === 'routed')) {
                    // The answer precedes this special tool call. Older hosts need a
                    // silent final step instead, which im-robot resolves to that answer.
                    const control = exec;
                    control.concludeTurn?.();
                    const result = outcome.status === 'kept' ? 'app only' : outcome.status === 'held' ? 'held until quiet hours end' : 'also to WeChat';
                    return { ok: true, message: `Destination chosen for the existing answer: ${result}. Do not repeat it. If a final reply is required, write exactly ${SILENT_REPLY}.` };
                }
                const named = paths.length === 0 ? '' : ` Then ${paths.map(path => workspaceName(person.cwd, path)).join(', ')} ${paths.length === 1 ? 'goes' : 'go'} after it, one message each; do not repeat their paths in the reply. Upload starts only after this turn ends; the host queues, uploads, and retries it automatically (even across restarts). Do not claim it is already delivered during this turn, and do not resend or schedule a wake-up to check it later unless the WeChat delivery context reports a failure or the user asks again.`;
                switch (outcome.status) {
                    case 'unavailable':
                        return { ok: false, message: `No chat app is connected, so your reply stays in the app${paths.length === 0 ? '' : ' and no file was sent'}. Write it as usual.` };
                    case 'no-turn':
                        return { ok: false, message: 'No turn of this conversation is running, so nothing was routed.' };
                    case 'duplicate-files': {
                        const zone = deps.zone(agent);
                        const list = outcome.duplicates.map((item) => {
                            const name = person.cwd === undefined ? item.path : workspaceName(person.cwd, item.path);
                            if (item.state === 'sent')
                                return `${name} (already sent at ${shortTime(item.at, zone)})`;
                            if (item.state === 'held')
                                return `${name} (already queued, held until ${shortTime(item.at, zone)})`;
                            if (item.state === 'awaiting-message')
                                return `${name} (already queued, waiting for the user's next WeChat message)`;
                            return `${name} (already queued since ${shortTime(item.at, zone)})`;
                        }).join('; ');
                        return {
                            ok: false,
                            message: `Blocked duplicate file send on an automatic turn: ${list}. Nothing was routed. The host already sent or queued these files; do not resend them unless the WeChat delivery context reports a failure or the user asks again. If you have something new to tell them, call im_route again without already-sent files; otherwise reply with exactly ${SILENT_REPLY}.`,
                        };
                    }
                    case 'kept':
                        return { ok: true, message: 'Your final reply in this turn stays in the app only.' };
                    case 'held':
                        return { ok: true, message: `It is quiet hours: your final reply shows in the app now and goes to WeChat by itself at ${shortTime(outcome.until, deps.zone(agent))}.${named} ${CHAT_FORMAT}` };
                    default:
                        return { ok: true, message: `Your final reply in this turn goes to WeChat too.${named} ${CHAT_FORMAT}` };
                }
            }),
        }),
        defineTool({
            name: 'wake_after',
            description: 'Wake yourself later, for something with no place in the schedule: "call me in ten minutes", checking back on something, or work that can wait for DeepSeek\'s off-peak hours (off_peak). Things with a time belong in the schedule, which wakes you by itself.',
            parameters: {
                reason: { type: 'string', required: true, description: 'What to do then, in a few words. You read this when you wake.' },
                off_peak: { type: 'boolean', description: 'true for work that can wait: you are woken once DeepSeek\'s peak hours are over (when they end, without minutes or time; else at the first off-peak moment from then on).' },
                minutes: { type: 'integer', description: 'How many minutes from now.' },
                date: { type: 'string', description: `The date, ${DATE_HINT}, when not today. Use with time, instead of minutes.` },
                time: { type: 'string', description: `The time, ${TIME_HINT}. Use instead of minutes.` },
                through_quiet: { type: 'boolean', description: 'true only when the user asked to be alerted at exactly this moment inside their quiet hours ("wake me at 3 for my flight").' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('wake_after', args)),
            execute: (args, exec) => run(exec, (person, agent, now) => {
                if (args.reason.trim() === '')
                    return { ok: false, message: 'A wake-up needs a reason.' };
                const zone = deps.zone(agent);
                if (args.off_peak === true)
                    return wakeOffPeak(person, now, zone, args);
                const at = wakeTime(args, now, zone);
                if (typeof at === 'string')
                    return { ok: false, message: at };
                const throughQuiet = args.through_quiet === true;
                if (throughQuiet && !deps.service.turnFromUser(agent.session.id)) {
                    return { ok: false, message: 'through_quiet is only for a moment the user asks for, and no message of theirs is in this turn. Leave it out.' };
                }
                const added = deps.service.addWake(person, { at, reason: args.reason.trim(), throughQuiet });
                if (added === undefined)
                    return { ok: false, message: 'Too many wake-ups are waiting. Cancel some first.' };
                const span = throughQuiet ? undefined : quietSpanAt(assistantSettings(person), at, zone);
                return {
                    ok: true,
                    message: span === undefined
                        ? `You will be woken at ${shortTime(at, zone)}.`
                        : `That falls in quiet hours, so you will be woken when they end, at ${shortTime(span.end, zone)}.`,
                };
            }),
        }),
        defineTool({
            name: 'heartbeat_note',
            description: 'Plan your own later work: leave yourself a note that comes with one of your coming heartbeats, on top of what that heartbeat says anyway. '
                + 'Call it once per step to lay out several. For an exact moment use wake_after; what the user has to do goes in the schedule.',
            parameters: {
                note: { type: 'string', required: true, description: `What to do then, in English, with everything you need to know to do it: at most ${MAX_NOTE_CHARS} characters. You read it when that heartbeat comes.` },
                after: { type: 'integer', description: `Which heartbeat from now: 1 is the next one (the default), 3 the third, at most ${MAX_NOTE_BEATS}.` },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('heartbeat_note', args)),
            execute: (args, exec) => run(exec, (person, agent) => {
                const note = args.note.trim();
                const after = args.after ?? 1;
                if (note === '')
                    return { ok: false, message: 'The note is empty.' };
                if ([...note].length > MAX_NOTE_CHARS)
                    return { ok: false, message: `A note holds at most ${MAX_NOTE_CHARS} characters. Put longer material in a project with project_update and name it here.` };
                if (!Number.isInteger(after) || after < 1 || after > MAX_NOTE_BEATS)
                    return { ok: false, message: `after must be a whole number from 1 to ${MAX_NOTE_BEATS}.` };
                if (assistantSettings(person).heartbeatMinutes <= 0)
                    return { ok: false, message: 'Heartbeats are switched off in the settings, so a note would never come. Use wake_after with a time instead.' };
                const added = deps.service.addBeatNote(person, after, note);
                if (added === undefined)
                    return { ok: false, message: `${MAX_NOTES} notes are already waiting. Cancel some with wake_cancel first.` };
                if (added.at === undefined)
                    return { ok: true, message: 'Note kept, but every regular heartbeat falls in quiet hours. Only other work such as a daily brief can advance it. Use wake_after for a specific time.' };
                return { ok: true, message: `This comes with heartbeat ${added.beat}, around ${shortTime(added.at, deps.zone(agent))}, or sooner when other things wake you before.` };
            }),
        }),
        defineTool({
            name: 'wake_cancel',
            description: 'Cancel wake-ups and heartbeat notes you set, found by words in them.',
            parameters: {
                match: { type: 'string', required: true, description: 'Words from the reason or the note.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('wake_cancel', args)),
            execute: (args, exec) => run(exec, (person) => {
                if (args.match.trim() === '')
                    return { ok: false, message: 'Say which one.' };
                const removed = deps.service.cancelWakes(person, args.match);
                return removed.length === 0
                    ? { ok: false, message: `No wake-up or note mentions "${args.match}".` }
                    : { ok: true, message: `Cancelled: ${removed.join('; ')}.` };
            }),
        }),
        defineTool({
            name: 'quiet_set',
            description: 'Change quiet hours, only because the user asked for it in this turn: never because of an event, a task, a report, or your own judgment. '
                + 'Daily hours repeat every day; temporary hours are for now or one stretch ("no messages until 10 tomorrow"), on top of the daily ones.',
            parameters: {
                daily_start: { type: 'string', description: `New start of the daily hours, ${TIME_HINT}. With daily_end. Both empty turn them off.` },
                daily_end: { type: 'string', description: `New end of the daily hours, ${TIME_HINT}.` },
                until_date: { type: 'string', description: `Temporary hours: the last date, ${DATE_HINT}; today when omitted.` },
                until_time: { type: 'string', description: `Temporary hours: when they end, ${TIME_HINT}.` },
                from_date: { type: 'string', description: `Temporary hours: the first date, ${DATE_HINT}, when not starting now.` },
                from_time: { type: 'string', description: `Temporary hours: when they start, ${TIME_HINT}, when not starting now.` },
                clear_temporary: { type: 'boolean', description: 'true ends the temporary hours.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('quiet_set', args)),
            execute: (args, exec) => run(exec, async (person, agent, now) => {
                if (!deps.service.turnFromUser(agent.session.id)) {
                    return { ok: false, message: 'Quiet hours change only when the user asks, and no message of theirs is in this turn, so nothing changed.' };
                }
                const zone = deps.zone(agent);
                const patch = {};
                const said = [];
                if (args.daily_start !== undefined || args.daily_end !== undefined) {
                    const start = args.daily_start ?? '';
                    const end = args.daily_end ?? '';
                    if (start === '' && end === '') {
                        said.push('Daily quiet hours are off.');
                    }
                    else {
                        const invalid = invalidTiming({ time: start, endTime: end });
                        if (invalid !== undefined)
                            return { ok: false, message: invalid };
                        if (start === end)
                            return { ok: false, message: 'The start and the end are the same. Both empty turn daily quiet hours off.' };
                        said.push(`Daily quiet hours are ${start}–${end}.`);
                    }
                    patch.quietStart = start;
                    patch.quietEnd = end;
                }
                if (args.clear_temporary === true) {
                    patch.tempQuietFrom = undefined;
                    patch.tempQuietUntil = undefined;
                    said.push('Temporary quiet hours are off.');
                }
                else if (args.until_time !== undefined) {
                    const invalid = invalidTiming({ date: args.until_date, time: args.until_time, endDate: args.from_date, endTime: args.from_time });
                    if (invalid !== undefined)
                        return { ok: false, message: invalid };
                    const until = zonedToUtc(args.until_date ?? local(now, zone).iso, args.until_time, zone);
                    const from = args.from_time === undefined ? now : zonedToUtc(args.from_date ?? local(now, zone).iso, args.from_time, zone);
                    if (until <= now)
                        return { ok: false, message: 'That end has already passed. Check the date.' };
                    if (until <= from)
                        return { ok: false, message: 'The end is before the start.' };
                    patch.tempQuietFrom = from;
                    patch.tempQuietUntil = until;
                    said.push(`Temporary quiet hours run ${from <= now ? 'from now' : `from ${shortTime(from, zone)}`} until ${shortTime(until, zone)}.`);
                }
                if (Object.keys(patch).length === 0)
                    return { ok: false, message: 'Nothing to change: give daily_start and daily_end, until_time, or clear_temporary.' };
                await deps.service.updateSettings(person.id, patch);
                return { ok: true, message: said.join(' ') };
            }),
        }),
        defineTool({
            name: 'brief_set',
            description: 'Change when the daily brief comes, or turn it off, only because the user asked for it in this turn: never because of an event, a task, or your own judgment.',
            parameters: {
                time: { type: 'string', required: true, description: `The new time, ${TIME_HINT}. Empty turns the daily brief off.` },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('brief_set', args)),
            execute: (args, exec) => run(exec, async (person, agent) => {
                if (!deps.service.turnFromUser(agent.session.id)) {
                    return { ok: false, message: 'The daily brief changes only when the user asks, and no message of theirs is in this turn, so nothing changed.' };
                }
                const time = args.time.trim();
                if (time === '') {
                    await deps.service.updateSettings(person.id, { dailyBriefTime: '' });
                    return { ok: true, message: 'The daily brief is off.' };
                }
                const invalid = invalidTiming({ time });
                if (invalid !== undefined)
                    return { ok: false, message: invalid };
                await deps.service.updateSettings(person.id, { dailyBriefTime: time });
                const settings = assistantSettings(person);
                return {
                    ok: true,
                    message: inDailyQuiet(settings, time)
                        ? `The daily brief is set to ${time}, but that is inside the daily quiet hours (${settings.quietStart}–${settings.quietEnd}), so it will come at ${settings.quietEnd}. Tell them, and change quiet hours only if they say so.`
                        : `The daily brief comes at ${time} from now on.`,
                };
            }),
        }),
        defineTool({
            name: 'media_copy',
            description: `Copy a file the user sent from a chat app out of ${inAssistantFolder(INBOX_FOLDER)}/ (or a picture from ${inAssistantFolder(TEMP_FOLDER)}/) into a folder of the workspace, before you or a worker use it. Files there are removed after some days, so nobody works on them there.`,
            parameters: {
                file: { type: 'string', required: true, description: 'The file: the path their message gave, or its name in the WeChat inbox.' },
                to: { type: 'string', required: true, description: 'The folder, relative to the workspace, such as projects/装修 or files, or the full path of a folder in a standard workspace you took over. Created when missing; never inside .assistant/.' },
            },
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('media_copy', args)),
            execute: (args, exec) => run(exec, (person, agent) => {
                if (person.cwd === undefined)
                    return { ok: false, message: 'This assistant has no workspace.' };
                if (!deps.canWrite(agent)) {
                    return { ok: false, message: 'This assistant is read-only. No folder or file was created.' };
                }
                return copyFromInbox(person.cwd, args.file, args.to, deps.service.takenOver(person).map(workspace => workspace.path));
            }),
        }),
        defineTool({
            name: 'schedule_image',
            description: `Draw their schedule for the seven days from today as a picture (reminders are not shown), saved in ${inAssistantFolder(TEMP_FOLDER)}/ of the workspace. Send it with im_route and files when they want it on WeChat; it shows in the app by itself.`,
            parameters: {},
            output: OUTPUT,
            presentCall: args => card(recordToolTitle('schedule_image', args)),
            execute: (_args, exec) => run(exec, async (person, agent, now) => {
                if (person.cwd === undefined)
                    return { ok: false, message: 'This assistant has no workspace.' };
                const zone = deps.zone(agent);
                const today = local(now, zone).iso;
                const layout = weekLayout(parseSchedule(workspaceStore(person.cwd).read(CALENDAR_FILE)), today, now, zone);
                const first = layout.days[0];
                const last = layout.days[layout.days.length - 1];
                const path = inAssistantFolder(`${TEMP_FOLDER}/日程-${today}.png`);
                await renderPng(weekSvg(layout, `日程 · ${first.label} ${first.weekday} – ${last.label} ${last.weekday}`), join(person.cwd, path));
                return { ok: true, message: `Saved ${path}: their schedule from ${first.label} ${first.weekday} to ${last.label} ${last.weekday}, as a picture they can see in the app now. To send it on WeChat, call im_route with send true and files ["${path}"]. Pictures there are removed after ${TEMP_DAYS} days.` };
            }),
        }),
    ];
}
