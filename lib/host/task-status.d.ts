/**
 * The task board follows each task's worker (the user's choice, 2026-12-11):
 * the host, not the model, says whether it is working, done, or failed.
 *
 * - A worker the assistant started begins a turn: its tasks are working.
 * - It settles: the host hands the assistant a notice (`subagent-settled`),
 *   which opens with how the worker ended and carries its closing report. A
 *   finished worker's tasks follow the report's `Status:` line (done and nothing
 *   to do: done; failed: failed; blocked, which waits for the user: still
 *   working); a worker that failed, was stopped, ran out of room, or declined
 *   leaves its tasks failed, with the reason as the detail's last line.
 * - The assistant often names a task's worker only after starting it, so the
 *   host keeps each worker's last state for a while and a task named later
 *   takes it at once (`stateOf`, which `task_set` reads).
 *
 * Archived tasks are left alone. The notice reaches the host through the
 * assistant's own `followup` and `steer`, which the host calls with it; there is
 * no hook in between, so the two are wrapped on each assistant's agent and every
 * message passes on unchanged (`watchSettlements`).
 * @module dsh-assisstant/host/task-status
 */
import type { WorkState } from './records/tasks.ts';
import type { AgentLike } from './types.ts';
/** How long a worker's last state is kept for a task named after it, in ms. */
export declare const STATE_KEPT_MS: number;
/**
 * Where a notice leaves its worker.
 * @param message - what the host is about to hand the assistant.
 * @returns the worker and its state, or undefined when the message is no settlement notice.
 */
export declare function settledState(message: unknown): {
    readonly worker: string;
    readonly state: WorkState;
} | undefined;
/** What the tracker needs. */
export interface TaskTrackerDeps {
    now(): number;
    warn(message: string): void;
    /** The workspace folder of an assistant conversation, or undefined when it is not one. */
    folderOf(assistantSessionId: string): string | undefined;
}
/** Follows the workers of assistant conversations onto their task boards. */
export declare class TaskTracker {
    private readonly deps;
    private readonly states;
    constructor(deps: TaskTrackerDeps);
    /**
     * A worker the assistant started began a turn.
     * @param assistant - the assistant conversation.
     * @param worker - the worker.
     */
    started(assistant: string, worker: string): void;
    /**
     * A message the host is about to hand an assistant: a settlement notice moves its worker's tasks.
     * @param assistant - the assistant conversation.
     * @param message - the message.
     */
    observe(assistant: string, message: unknown): void;
    /** @returns where a worker stands, when the host has seen it lately. */
    stateOf(worker: string): WorkState | undefined;
    /** Record a worker's state and carry it onto its assistant's tasks. */
    private set;
    /** Forget the workers that ended more than {@link STATE_KEPT_MS} ago. */
    private prune;
}
/**
 * Show every message the host hands an assistant's agent to `seen` first; each passes on unchanged, unless
 * `seen` keeps it from the assistant (the host's own model research, whose report is for no one).
 * @param agent - an assistant conversation's agent.
 * @param seen - called with each message, true to keep it from the agent; whatever it throws stays inside, and the message goes on.
 * @returns puts the agent's own methods back.
 */
export declare function watchSettlements(agent: AgentLike, seen: (message: unknown) => boolean | void): () => void;
