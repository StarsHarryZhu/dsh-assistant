/**
 * The assistant's own copy of complete-subagent (`vendor/complete-subagent`).
 *
 * It runs while its row is on (`complete-subagent.ts`), keeps its files in this
 * package's data folder, and registers its tools and prompt texts only in the two
 * hidden presets, where they stand in front of any global tool of the same name.
 * The presets stay claimed and the fence refuses {@link DELEGATION_TOOLS} while the
 * copy is off, so an installed complete-subagent serves every other session and
 * never the assistant's, whichever version it is and whether either is on or off.
 * @module dsh-assisstant/host/own-subagents
 */
import type { Context } from '@deepseek-ai/cordis';
import type { WorkerRequest } from '../../vendor/complete-subagent/index.js';
import type { ModelNote } from '../../vendor/complete-subagent/host/notes.js';
import type { Terms } from '../../vendor/complete-subagent/host/terms.js';
import type { WorkerModel } from '../shared/settings.ts';
import type { AgentLike } from './types.ts';
/** The services the copy needs before it can start. */
export declare const SUBAGENT_SERVICES: readonly string[];
/**
 * What the copy calls the roles in every text a model reads (the user's naming, 2026-12-11): the
 * agents it starts are workers, the one that starts them is the assistant.
 */
export declare const WORKER_TERMS: Terms;
/**
 * Every tool a complete-subagent may register, which must not stand in for the copy while that is off: the
 * copy's own names, and an installed one's for the model switch.
 */
export declare const DELEGATION_TOOLS: readonly string[];
/**
 * Keep installed copies away from the assistant's presets, whether the own copy runs or not.
 * @returns ends the claim.
 */
export declare const claimOwnPresets: () => (() => void);
/** Runs the copy and puts its tools into each preset, whichever of the two comes up first. */
export declare class OwnSubagents {
    private readonly directory;
    private readonly listed;
    private readonly modelsFor?;
    private copy;
    private models;
    /** The presets that are up, each with what to call when the copy comes or goes. */
    private readonly presets;
    /** @param directory - where the copy keeps its workers' bindings and the model notes. */
    constructor(directory: string, listed: (model: WorkerModel) => Promise<boolean>, modelsFor?: ((sessionId: string) => readonly WorkerModel[]) | undefined);
    /** @returns whether the copy runs. */
    get running(): boolean;
    /**
     * Start the copy, until the context ends.
     * @param ctx - a context with {@link SUBAGENT_SERVICES}.
     */
    start(ctx: Context): void;
    /**
     * Offer the tools to one preset's agents, until the preset's context ends.
     * @param preset - the context of a plugin mounted in the preset, with `tools` and `systemPrompt`.
     * @param changed - called whenever the copy has started, before its tools arrive, or stopped.
     */
    mount(preset: Context, changed?: () => void): void;
    /**
     * Start a worker of an assistant as `delegate` would, with no folder.
     * @param parent - the assistant's live agent.
     * @param request - the task and model choice. Automatic research inherits the conversation's model and effort.
     * @returns the worker's id.
     * @throws while the copy is off, or when the host refuses the start.
     */
    startWorker(parent: AgentLike, request: WorkerRequest): Promise<string>;
    /** @returns the model notes table, or undefined while the copy is off. */
    notes(): readonly ModelNote[] | undefined;
    /** Expire notes only through the embedded table, so its cached descriptions agree with disk. */
    removeNotes(keys: readonly string[]): void;
    /** @param models - the models workers may run, in order. */
    setChildModels(models: readonly WorkerModel[]): void;
}
/**
 * Take over what earlier versions kept in an installed complete-subagent's
 * folder: the bindings of the assistant's own workers and their nested workers, which a
 * woken worker still needs, and the model notes (copied, since they serve both).
 * @param shared - the installed plugin's data folder.
 * @param own - this package's folder for its copy.
 * @param conversations - the assistants' session ids.
 * @returns how many bindings moved.
 */
export declare function adoptWorkers(shared: string, own: string, conversations: ReadonlySet<string>): number;
