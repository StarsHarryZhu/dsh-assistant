/**
 * The host has the worker models looked up by itself (the user's request,
 * 2026-12-11), instead of asking the assistant to start the research beside
 * other work: a ticked model with no note in complete-subagent's notes table, a
 * note more than 90 days old, or a model the host now describes differently
 * (another name, context window, or set of reasoning efforts) gets one worker,
 * with no folder, that searches the web and records each model with
 * `model_notes_set` itself.
 *
 * - Only ticked models still in the DSH catalog are researched. Others keep
 *   their notes untouched for 90 consecutive days of inactivity.
 * - New and changed models are looked up at once; models whose notes only grew
 *   old wait for DeepSeek's off-peak hours, like other work that can wait.
 * - One research worker runs at a time; a model whose research failed waits a
 *   day before the next try. The first time it runs, the models that already
 *   have notes have their description written down, not researched.
 * - An eligible assistant owns the worker, preferring the last used. The worker
 *   inherits that conversation's live model and reasoning effort. Its task
 *   appears on that board like any other. Its report goes to
 *   no one (the settings row drops the notice), so the assistant is never woken
 *   for it.
 * @module dsh-assisstant/host/model-research
 */
import type { WorkerModel } from '../shared/settings.ts';
import type { WorkState } from './records/tasks.ts';
/** How old a note may grow before the model is looked up again. */
export declare const STALE_DAYS = 90;
/** Independent of the age of a note when its model becomes unavailable. */
export declare const RETENTION_MS: number;
/** How long a model whose research failed waits for the next try. */
export declare const RETRY_MS = 86400000;
/** How long a research worker may run before it counts as lost (the app closed under it, say). */
export declare const RUN_LIMIT_MS: number;
/** Why a model is looked up. */
export type ResearchReason = 'new' | 'changed' | 'stale';
/** A note as the research reads it. */
export interface NoteDate {
    readonly model: string;
    /** "YYYY-MM-DD". */
    readonly checked: string;
}
/** Where a research worker goes. */
export interface ResearchStart {
    readonly description: string;
    readonly prompt: string;
    /** Let Desktop use the owning conversation's current model and reasoning effort. */
    readonly inheritModel: true;
}
/** What the research needs. */
export interface ModelResearchDeps {
    /** The state file. */
    readonly file: string;
    now(): number;
    warn(message: string): void;
    /** Checked models whose notes the plugin maintains. */
    models(): readonly WorkerModel[];
    /** The current DSH catalog for a provider. Undefined means it could not be read. */
    listed(provider: string): Promise<ReadonlySet<string> | undefined>;
    /** The notes table; undefined while the assistant's complete-subagent is off. */
    notes(): readonly NoteDate[] | undefined;
    removeNotes(keys: readonly string[]): void;
    /** How the host describes a model now; undefined when it cannot tell. */
    fingerprint(model: WorkerModel): Promise<string | undefined>;
    /** Whether work that can wait may run at this instant. */
    offPeak(now: number, assistant?: string): boolean;
    /** Only assistants ready for delegation, in profile order. */
    owners?(): readonly {
        id: string;
        models: readonly WorkerModel[];
    }[];
    /**
     * Start the worker under an assistant and file it on that assistant's board.
     * @param preferred - the assistant used last, if any.
     * @returns the worker's id, or undefined when no assistant can take it.
     */
    start(preferred: string | undefined, run: ResearchStart, models: readonly string[]): Promise<string | undefined>;
}
/**
 * The task the research worker gets.
 * @param models - the models.
 * @returns the prompt.
 */
export declare function researchPrompt(models: readonly WorkerModel[]): string;
/** Has the worker models looked up when their notes are missing, old, or describe another model. */
export declare class ModelResearch {
    private readonly deps;
    private busy;
    private pending;
    private state;
    constructor(deps: ModelResearchDeps);
    /** @returns the research worker now, if one runs. */
    get worker(): string | undefined;
    /**
     * An assistant was used; the next research goes under it.
     * @param assistant - its id in the assistant list.
     */
    used(assistant: string): void;
    /**
     * A worker settled.
     * @param worker - its id.
     * @param state - where it ended.
     * @returns whether it was the research worker, whose notice goes to no one.
     */
    settled(worker: string, state: WorkState): boolean;
    /** Look at the models now and start the research when it is due; never throws. */
    check(): Promise<void>;
    /** Read each ticked provider once. A failed catalog read cannot confirm a removal or a return. */
    private reconcile;
    /** The active models due now, each with why, and the descriptions read on the way. */
    private due;
    private run;
    private load;
    private save;
}
/**
 * How the host describes a model, to see it change.
 * @param info - the host's model info.
 * @returns a short text that changes when the name, context window, or efforts do.
 */
export declare function fingerprintOf(info: {
    readonly name?: string;
    readonly context?: {
        readonly contextWindow?: number;
    };
    readonly reasoning?: {
        readonly efforts?: readonly {
            readonly id: string;
        }[];
    };
}): string;
