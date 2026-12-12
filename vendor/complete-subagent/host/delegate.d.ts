/**
 * The delegation tools: `delegate` starts a fresh child on the host's `spawn`
 * backend, `delegate_fork` one that inherits this conversation on `fork`.
 *
 * Children run on the host's own subagent runtime, so `send_message`,
 * `list_agents`, `interrupt_agent`, the child conversations in the UI, result
 * notices, and cold resume all work as they do for the official tools. The
 * call decides the child's access and route first, stores the binding under a
 * reserved child id, and only then starts the child, so the fence applies from
 * the child's first step and no binding has to be matched afterwards.
 * @module complete-subagent/host/delegate
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ChildModel } from '../shared/settings.ts';
import type { AccessDeps } from './access.ts';
import type { NotesResearch } from './models.ts';
import type { ModelNotes } from './notes.ts';
import type { AgentLike, DelegateTool, LlmLike, SubagentsLike } from './types.ts';
/** What the delegation tools read. */
export interface DelegateDeps extends AccessDeps {
    readonly subagents: SubagentsLike;
    /** The LLM runtime, read at call time because it is optional. */
    readonly llm: () => LlmLike | undefined;
    /** Reserves child ids; replaceable in tests. */
    readonly newId?: () => string;
    /** Agent preset a `delegate` child runs; undefined keeps the parent's. */
    readonly childPreset?: string;
    /** False keeps a `delegate` child off the parent's own model when models are listed. */
    readonly ownModel?: boolean;
    /** The model notes table, shown under each listed model. */
    readonly notes?: ModelNotes;
    /** Depth limit of this copy; undefined uses the host's setting. */
    readonly maxDepth?: number;
    /** Who has missing and old model notes looked up; the parent unless set. */
    readonly notesResearch?: NotesResearch;
}
/** The arguments of one delegation call. */
export interface DelegateArgs {
    readonly description: string;
    readonly prompt: string;
    readonly cwd?: string;
    readonly writable_paths?: string[];
    readonly model?: string;
    readonly reasoning_effort?: string;
}
/**
 * Build one delegation tool for the current settings. The model list is fixed
 * into the schema, so the entry rebuilds the tools when the settings change.
 * The model notes are not: the description reads them whenever the host
 * projects the schema, so a note shows from the parent's next step.
 * @param tool - which tool.
 * @param models - the settings' model list.
 * @param deps - shared state and services.
 * @returns a registry-ready definition.
 */
export declare function createDelegateTool(tool: DelegateTool, models: readonly ChildModel[], deps: DelegateDeps): ToolDefinition;
/**
 * Start one child: decide its access and model, bind it to its parent, and
 * hand it to the host. A delegation call does this, and so does a package that
 * carries its own copy and starts a worker itself.
 * @param deps - shared state and services.
 * @param request - the backend, the parent, the model list and rule, the call's fields, and its cancellation.
 * @returns the child's id.
 */
export declare function startChild(deps: DelegateDeps, request: {
    readonly tool: DelegateTool;
    readonly parent: AgentLike;
    readonly models: readonly ChildModel[];
    readonly ownModel: boolean;
    readonly args: DelegateArgs;
    readonly signal: AbortSignal;
}): Promise<string>;
/**
 * Whether an agent may delegate on a backend now: the backend is registered
 * and the agent is below the depth limit, this copy's own or else the user's.
 * A limit that cannot be read leaves the tool visible; the runtime then
 * rejects the start.
 * @param subagents - the subagent runtime.
 * @param tool - which tool.
 * @param agent - the would-be parent.
 * @param configured - this copy's depth limit; undefined uses the host's setting.
 * @returns true when the tool should be offered.
 */
export declare function canStart(subagents: SubagentsLike, tool: DelegateTool, agent: AgentLike, configured?: number): boolean;
