/**
 * The heartbeat: everything an assistant does on its own, without the host's
 * automation tasks. Checked once a minute per assistant, it wakes the assistant
 * conversation with one note when something is due:
 *
 * - the daily brief at its set time, every day, even when today is free;
 * - a reminder read from `schedule.json`, sent as written without the model
 *   when it is the only input, including on WeChat if configured,
 * - a wake-up the model set for itself (`wake_after`);
 * - the heartbeat itself every `heartbeatMinutes`, which reaches the model only
 *   while `heartbeatIdleWake` is on when nothing else is due;
 * - a note the model left itself for that heartbeat (`heartbeat_note`): heartbeats
 *   are numbered, so a plan can be laid out over the coming ones;
 * - once after every start of the app, what was cut off when it closed (see
 *   unfinished.ts);
 * - once a day, with a heartbeat of its own, the tidying of the records (see
 *   records/tidy.ts);
 *
 * Inside quiet hours nothing fires but a wake-up the user asked to come through
 * them and the one after a start, which puts work back on its way and tells the
 * user nothing; a reply routed to the chat app in them waits in im-robot's outbox
 * until they end. Once a day it also has old files of the chat inbox and expired
 * records removed.
 *
 * WeChat stops taking the assistant's messages about a day after the user's
 * last message there, so shortly before that (or before quiet hours holding
 * that moment) the host itself, without the model, asks them on WeChat to write
 * once more; once per window, and never after it closed.
 * Each assistant's state is a file in the plugin's data folder, so a restart
 * repeats nothing and misses nothing that is still ahead.
 * @module dsh-assisstant/host/heartbeat
 */
import type { AssistantSettings, Person } from '../shared/settings.ts';
import type { Delivery } from './reminder-delivery.ts';
import type { DueReminder } from './records/calendar.ts';
import type { RunCleanup } from './records/tidy.ts';
import type { ScheduleLike } from './types.ts';
import type { StartReport } from './unfinished.ts';
/**
 * Remove a session's automation tasks, which earlier versions used for reminders and the heartbeat replaces.
 * Each change is made as that session, so its own agent is not told about it.
 * @param schedule - the host's schedule service.
 * @param sessionId - the assistant conversation.
 */
export declare function clearAutomationTasks(schedule: ScheduleLike, sessionId: string): Promise<void>;
/** A time the model asked to be woken. */
export interface WakeRequest {
    readonly id: string;
    /** Epoch milliseconds. */
    readonly at: number;
    readonly reason: string;
    /** The user asked for exactly this moment, so quiet hours do not hold it back. */
    readonly throughQuiet: boolean;
    /** Work that can wait: DeepSeek's peak hours hold it back as well. */
    readonly offPeak?: boolean;
}
/** A note the model left itself for a later heartbeat. */
export interface BeatNote {
    readonly id: string;
    /** The number of the heartbeat it comes with. */
    readonly beat: number;
    readonly text: string;
}
/** What the heartbeat needs from the plugin. */
export interface HeartbeatDeps {
    now(): number;
    people(): readonly Person[];
    /** The user's IANA zone. */
    zoneFor(person: Person): string;
    /** A file's text, undefined when absent. */
    read(path: string): string | undefined;
    /** Whether the assistant conversation is running a turn. */
    running(sessionId: string): boolean;
    /** Whether a chat app is connected and switched on for this assistant. */
    chatConnected(person: Person): boolean;
    /**
     * Send a note into the assistant conversation.
     * @param reachQuiet - quiet hours are on, and the turn may reach the user in them.
     */
    sendNote(sessionId: string, text: string, reachQuiet: boolean): void | Promise<void>;
    /** Send reminders whose time has come, word for word, without the model: in the app, and on WeChat for those that say so. */
    remind?(person: Person & {
        cwd: string;
    }, sessionId: string, due: readonly DueReminder[], delivery: Delivery): void | Promise<string[]>;
    /** Make the assistant folder where it is missing; called first on every look, so one deleted by accident comes back within a minute. */
    prepare?(person: Person): void;
    /** Remove expired files and records. The supplied runner tracks each category. */
    prune?(person: Person & {
        cwd: string;
    }, run: RunCleanup, now: number, zone: string): void;
    /** What the records hold, for the model to tidy; undefined when nothing is recorded. */
    tidy?(person: Person): string | undefined;
    /** What this assistant is still to be told after a start of the app; undefined when nothing. */
    start?(person: Person): StartReport | undefined;
    /** The assistant has been told. */
    startTold?(person: Person): void;
    /** When the chat app stops taking the assistant's messages, while one is connected and that is known. */
    chatWindow?(person: Person): number | undefined;
    /** Send text straight to the chat app, without the model; throws when it cannot. */
    sendChat?(person: Person, text: string): void;
    /** Whether DeepSeek's peak hours hold back work that can wait at this instant. */
    inPeak?(at: number, person: Person): boolean;
    warn(message: string): void;
    /** The folder of the state files. */
    directory: string;
}
/**
 * First regular heartbeat strictly after an instant in the assistant's zone.
 * Rebuild the same wall-clock times every day. Only midnight can be too close
 * to yesterday's final slot. Skips never shift later times.
 */
export declare function nextHeartbeat(settings: AssistantSettings, zone: string, after: number, lastStartAt?: number): number | undefined;
/** Most wake-ups one assistant may have waiting. */
export declare const MAX_WAKES = 50;
/** Most notes for later heartbeats one assistant may have waiting. */
export declare const MAX_NOTES = 50;
/** The furthest heartbeat a note may be for, counted from now. */
export declare const MAX_NOTE_BEATS = 500;
/** What the user reads on WeChat shortly before it stops taking the assistant's messages: in their language. */
export declare const WINDOW_NUDGE = "\u5FEB\u4E00\u5929\u6CA1\u5728\u5FAE\u4FE1\u91CC\u804A\u4E86\u3002\u5FAE\u4FE1\u89C4\u5B9A\u8D85\u8FC7\u4E00\u5929\u6CA1\u8BF4\u8BDD\uFF0C\u6211\u5C31\u6CA1\u6CD5\u5148\u7ED9\u4F60\u53D1\u6D88\u606F\u3002\u56DE\u6211\u4E00\u53E5\u5C31\u597D\uFF0C\u4E4B\u540E\u7684\u63D0\u9192\u548C\u65E5\u7A0B\u624D\u80FD\u7167\u5E38\u53D1\u8FC7\u6765\u3002";
/** What one note says. */
export interface NoteParts {
    readonly now: number;
    readonly zone: string;
    /** The heartbeat's number; undefined between two heartbeats, as for the wake-up after a start or one through quiet hours. */
    readonly beat?: number | undefined;
    /** Next regular heartbeat, null when all slots are quiet, undefined when off. */
    readonly nextBeat: number | null | undefined;
    /** Set for the daily brief: today's labels, empty when today is free. */
    readonly brief?: readonly string[] | undefined;
    /** Set once after the schedule moved from `ddl.md`: the usual reminder lead, in minutes. */
    readonly migrated?: number | undefined;
    readonly wakes: readonly WakeRequest[];
    /** What the model left itself for this heartbeat. */
    readonly notes?: readonly string[] | undefined;
    /** What a start of the app left to tell. */
    readonly start?: StartReport | undefined;
    /** What the records hold, when they are to be tidied now. */
    readonly tidy?: string | undefined;
    /** Whether a chat app is connected. */
    readonly chat: boolean;
    /** Whether quiet hours are on now, which only a wake-up the user asked for and the one after a start come through. */
    readonly inQuiet: boolean;
}
/**
 * The note that wakes an assistant. In English: only the model reads it.
 * @param parts - what is due.
 * @returns the system note.
 */
export declare function heartbeatText(parts: NoteParts): string;
/** Decides, per assistant and per minute, whether to wake it. */
export declare class Heartbeat {
    private readonly deps;
    private readonly states;
    private readonly inFlight;
    private readonly savedThrough;
    constructor(deps: HeartbeatDeps);
    /** Start the checking window as soon as a conversation exists, before the first minute boundary. */
    observe(person: Person): void;
    /** Only a moving cursor can wait. Everything affecting delivery is persisted immediately. */
    flush(): void;
    /** Keep the timer synchronous, but consume work only after its handoff. */
    private submit;
    private pathOf;
    private stateOf;
    /** The migration must stop if its notification cannot survive a restart. */
    recordImport(person: Person): void;
    private save;
    /** @returns the wake-ups an assistant has waiting, soonest first. */
    wakes(personId: string): readonly WakeRequest[];
    /**
     * Add a wake-up.
     * @returns the new wake-up, or undefined when too many are waiting.
     */
    addWake(personId: string, wake: Omit<WakeRequest, 'id'>): WakeRequest | undefined;
    /** @returns the notes an assistant left itself for later heartbeats, soonest first. */
    notes(personId: string): readonly BeatNote[];
    /**
     * Leave a note for a later heartbeat.
     * @param person - the assistant.
     * @param after - for which one: 1 is the next.
     * @param text - the note.
     * @returns the heartbeat's number and about when it comes (undefined while heartbeats are off), or undefined when too many are waiting.
     */
    addNote(person: Person, after: number, text: string): {
        beat: number;
        at: number | undefined;
    } | undefined;
    /**
     * Remove the wake-ups and heartbeat notes that contain the words.
     * @returns what those removed said.
     */
    cancelWakes(personId: string, match: string): string[];
    /** Forget a removed assistant. */
    forget(personId: string): void;
    /**
     * Check every assistant; call this once a minute.
     * @returns the session ids woken.
     */
    tick(): string[];
    private tickOne;
    /** Checkpoint each channel separately. Other scheduled work can run during a prolonged outage. */
    private submitReminders;
    /** Retry failed categories after five minutes, then hourly while the failure persists. */
    private prune;
    /** @returns what the records hold for the model to tidy, or nothing when they are empty or cannot be read. */
    private tidyView;
    /**
     * Ask the user on the chat app to write once more when it is about to stop
     * taking the assistant's messages: once per window, from its moment until it
     * closes, and only outside quiet hours (the caller checks those).
     */
    private nudgeIfClosing;
    /** Store the state, forgetting reminders of events long past. */
    private saveQuietly;
}
