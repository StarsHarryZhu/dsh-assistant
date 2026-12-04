/**
 * The watchdog: an outside control loop over the assistant conversations and
 * their workers (the Super-agent design's Watchdog, reduced to what a user
 * install needs). It watches activity, not processes:
 *
 * - an assistant conversation whose turn has produced no session event for the
 *   stall limit is stopped, and the conversation gets a system note so it
 *   tells the user in plain words;
 * - a worker that has gone quiet for the stall limit while running is reported
 *   once to whoever started it: its assistant conversation, or, for a helper,
 *   the worker it helps. Either decides whether to wait, ask it, or interrupt it.
 *   A helper's activity counts as that worker's, since a worker waiting for its
 *   helpers makes none of its own.
 * @module dsh-assisstant/host/watchdog
 */
/** Starts every system note, so the router tells it from the user's words. */
export const SYSTEM_PREFIX = '[assistant-system]';
/** Watches assistant sessions; the plugin feeds it events and ticks it on a timer. */
export class Watchdog {
    deps;
    sessions = new Map();
    constructor(deps) {
        this.deps = deps;
    }
    /**
     * Record one session event. A worker is tracked only from a turn's start to
     * its end: outside a turn it has nothing to stall, and an assistant starts a
     * new one for every errand, so keeping them would grow without end.
     * @param sessionId - the session.
     * @param role - its layer.
     * @param router - the assistant conversation it belongs to (itself for a router).
     * @param type - the event type.
     * @param lead - for a helper, the worker that started it.
     */
    observe(sessionId, role, router, type, lead) {
        const known = this.sessions.get(sessionId);
        if (lead !== undefined) {
            const leader = this.sessions.get(lead);
            if (leader !== undefined)
                leader.lastEventAt = this.deps.now();
        }
        if (role === 'worker') {
            if (type === 'turn/end') {
                this.sessions.delete(sessionId);
                return;
            }
            if (known === undefined && type !== 'turn/start')
                return;
        }
        const now = this.deps.now();
        const tracked = known ?? { role, router, ...(lead === undefined ? {} : { lead }), running: false, lastEventAt: now };
        tracked.lastEventAt = now;
        if (type === 'turn/start')
            tracked.running = true;
        if (type === 'turn/end')
            tracked.running = false;
        this.sessions.set(sessionId, tracked);
    }
    /**
     * The assistant conversation a session reports to.
     * @param sessionId - a router, a worker, or an unknown session.
     * @returns the router of a known session, else the id itself.
     */
    routerOf(sessionId) {
        return this.sessions.get(sessionId)?.router ?? sessionId;
    }
    /** Forget a session (a removed assistant's conversation). */
    forget(sessionId) {
        this.sessions.delete(sessionId);
    }
    /**
     * Act on every stall.
     * @returns the session ids acted on, for tests and logs.
     */
    tick() {
        const now = this.deps.now();
        const acted = [];
        for (const [sessionId, tracked] of this.sessions) {
            const limit = this.deps.stallMs(tracked.router);
            if (!tracked.running || now - tracked.lastEventAt < limit || tracked.handled === tracked.lastEventAt)
                continue;
            tracked.handled = tracked.lastEventAt;
            const minutes = Math.round(limit / 60_000);
            if (tracked.role === 'router') {
                tracked.running = false;
                this.deps.cancel(sessionId);
                this.deps.notify(sessionId, `${SYSTEM_PREFIX} Watchdog: the last turn made no progress for over ${minutes} minutes and was stopped automatically. Tell the user in one plain sentence that it did not get finished, and ask whether they want to try again in other words.`);
            }
            else if (tracked.lead !== undefined) {
                this.deps.notifyLead(tracked.lead, helperStallNote(sessionId, minutes));
            }
            else {
                this.deps.notify(tracked.router, `${SYSTEM_PREFIX} Watchdog: background worker ${sessionId} has made no progress for ${minutes} minutes. If needed, ask it with send_message, or stop it with interrupt_agent and start the work again. Do not tell the user unless the work cannot get done because of this.`);
            }
            acted.push(sessionId);
        }
        return acted;
    }
}
/**
 * @param helperId - the helper that stalled.
 * @param minutes - for how long.
 * @returns the watchdog's note to the worker that started it.
 */
export function helperStallNote(helperId, minutes) {
    return `${SYSTEM_PREFIX} Watchdog: your helper ${helperId} has made no progress for ${minutes} minutes. Ask it with send_message, or stop it with interrupt_agent and do that part again or yourself.`;
}
