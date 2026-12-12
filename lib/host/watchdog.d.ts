/**
 * The watchdog: an outside control loop over the assistant conversations and
 * their workers (the Super-agent design's Watchdog, reduced to what a user
 * install needs). It watches activity, not processes:
 *
 * - an assistant conversation whose turn has produced no session event for the
 *   stall limit is stopped, and the conversation gets a system note so it
 *   tells the user in plain words;
 * - a worker that has gone quiet for the stall limit while running is reported
 *   once to whoever started it: its assistant conversation, or, for a nested worker,
 *   the worker it helps. Either decides whether to wait, ask it, or interrupt it.
 *   A nested worker's activity counts as that worker's, since a worker waiting for its
 *   nested workers makes none of its own.
 * @module dsh-assisstant/host/watchdog
 */
/** Which side of the two layers a session is on. */
export type SessionRole = 'assistant' | 'worker';
/** What the watchdog needs from the plugin. */
export interface WatchdogDeps {
    now(): number;
    /** The stall limit in milliseconds of the assistant an assistant conversation belongs to. */
    stallMs(assistantSessionId: string): number;
    /** Stop an assistant conversation's running turn. */
    cancel(sessionId: string): void;
    /** Send a system note into an assistant conversation. */
    notify(assistantSessionId: string, text: string): void;
    /** Send a system note to a worker that has nested workers. */
    notifyLead(leadSessionId: string, text: string): void;
}
/** Starts every system note, so the assistant tells it from the user's words. */
export declare const SYSTEM_PREFIX = "[assistant-system]";
/** Watches assistant sessions; the plugin feeds it events and ticks it on a timer. */
export declare class Watchdog {
    private readonly deps;
    private readonly sessions;
    constructor(deps: WatchdogDeps);
    /**
     * Record one session event. A worker is tracked only from a turn's start to
     * its end: outside a turn it has nothing to stall, and an assistant starts a
     * new one for every errand, so keeping them would grow without end.
     * @param sessionId - the session.
     * @param role - its layer.
     * @param assistant - the assistant conversation it belongs to (itself for a assistant).
     * @param type - the event type.
     * @param lead - for a nested worker, the worker that started it.
     */
    observe(sessionId: string, role: SessionRole, assistant: string, type: string, lead?: string): void;
    /**
     * The assistant conversation a session reports to.
     * @param sessionId - a assistant, a worker, or an unknown session.
     * @returns the assistant of a known session, else the id itself.
     */
    assistantOf(sessionId: string): string;
    /** Forget a session (a removed assistant's conversation). */
    forget(sessionId: string): void;
    /**
     * Act on every stall.
     * @returns the session ids acted on, for tests and logs.
     */
    tick(): string[];
}
/**
 * @param nestedId - the nested worker that stalled.
 * @param minutes - for how long.
 * @returns the watchdog's note to the worker that started it.
 */
export declare function nestedStallNote(nestedId: string, minutes: number): string;
