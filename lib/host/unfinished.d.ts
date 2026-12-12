/**
 * What was running when the app last closed. The host resumes nothing by itself:
 * an assistant or a worker whose turn a quit, a crash, or a restart cut off stays
 * where it was until someone writes to it. So every running turn is written down
 * here, one file per assistant conversation, and at the next start the heartbeat
 * wakes each assistant once with what was cut off, to decide what goes on.
 *
 * A start of the app is told from a mere reload of this plugin (which happens in
 * the same process): after a reload an assistant is woken only when something of
 * its own was cut off.
 * @module dsh-assisstant/host/unfinished
 */
/** A turn that is running, or was when the app closed. */
export interface WorkEntry {
    /** The session: the assistant conversation itself, a worker, or a worker's nested worker. */
    readonly id: string;
    /** Who started it; absent for the conversation itself. */
    readonly parent?: string;
    /** What the one who started it called the task. */
    readonly label?: string;
    /** When the turn started, epoch milliseconds. */
    readonly since: number;
}
/** A worker whose work was cut off, its own or its nested workers'. */
export interface CutWorker {
    readonly id: string;
    readonly label?: string;
    /** When its cut turn started; absent when only nested workers it was waiting for were cut off. */
    readonly since?: number;
    readonly nested: readonly WorkEntry[];
}
/** What an assistant is told at a start. */
export interface StartReport {
    /** When the app was last seen running, when that is known. */
    readonly lastAlive?: number;
    /** Whether the assistant's own turn was cut off. */
    readonly own: boolean;
    readonly workers: readonly CutWorker[];
    /** The tasks the task board still marks as working, as the model reads them. */
    readonly working?: readonly string[];
}
/** What the ledger needs from the plugin. */
export interface WorkLedgerDeps {
    now(): number;
    /** Whether a session is running a turn right now. */
    running(sessionId: string): boolean;
    warn(message: string): void;
    /** The folder of the files. */
    readonly directory: string;
    /** Tells this run of the app from an earlier one. */
    readonly launch: string;
}
/** How a turn ended, from a `turn/end` event's data. */
export interface TurnEnd {
    readonly reason?: {
        readonly kind?: string;
        readonly reason?: {
            readonly kind?: string;
        };
    };
}
/**
 * How long a stopped turn stays written down. Closing the app stops turns too,
 * and the process is gone before this is over, so those stay; a turn the user,
 * the watchdog, or a parent stopped is dropped.
 */
export declare const STOPPED_GRACE_MS = 5000;
/** @returns an id of this run of the app, the same after a reload of this plugin. */
export declare function launchId(): string;
/** Writes down what is running, and tells each assistant at a start what was cut off. */
export declare class WorkLedger {
    private readonly deps;
    private readonly books;
    private readonly labels;
    private readonly stopping;
    constructor(deps: WorkLedgerDeps);
    private pathOf;
    /**
     * Read what the last run left for an assistant conversation that existed then.
     * Call it once per conversation at the start, before anything runs.
     * @param assistant - the assistant conversation.
     */
    open(assistant: string): void;
    private book;
    private save;
    /**
     * A worker was given its task. The host says so just after the worker's first turn started.
     * @param id - the worker.
     * @param label - what the one who started it called the task.
     */
    nameTask(id: string, label: string): void;
    /** Keep a task's name for when its worker is written to again. */
    private remember;
    /**
     * A turn started.
     * @param id - the session.
     * @param assistant - the assistant conversation it works for (itself for that conversation).
     * @param parent - who started the session; undefined for the conversation itself.
     */
    started(id: string, assistant: string, parent?: string): void;
    /**
     * A turn ended.
     * @param id - the session.
     * @param assistant - the assistant conversation it works for.
     * @param end - how it ended.
     */
    ended(id: string, assistant: string, end: TurnEnd | undefined): void;
    private keepStopped;
    /**
     * What an assistant is still to be told about this start.
     * @param assistant - the assistant conversation.
     * @returns the report, or undefined when it has been told or is owed none.
     */
    report(assistant: string): StartReport | undefined;
    /** The assistant has been told: it decides from here on. */
    told(assistant: string): void;
    /** Write down that the app is still running; call it once a minute. */
    alive(): void;
    /** Forget a removed assistant. */
    forget(assistant: string): void;
    /** The plugin goes away, with the app or for a reload: what runs now stays written down. */
    dispose(): void;
}
/**
 * The part of a heartbeat note that follows a start of the app. In English: only the model reads it.
 * @param report - what was cut off.
 * @param zone - the user's IANA zone.
 * @param silent - the reply that says nothing.
 * @returns the lines.
 */
export declare function startLines(report: StartReport, zone: string, silent: string): string[];
