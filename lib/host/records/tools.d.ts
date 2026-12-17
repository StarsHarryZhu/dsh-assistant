/**
 * The record tools: quick reads and writes of fixed files in one user's
 * workspace, in the same turn and without a worker. They register in
 * the two hidden presets' scope only, so no other session ever sees them.
 * Results are plain text for the model; a failure is a normal result it can act on.
 * @module dsh-assisstant/host/records/tools
 */
import type { SharedSettings } from '../service.ts';
import type { AssistantSettings } from '../../shared/settings.ts';
import type { AgentLike } from '../types.ts';
import type { RecordStore } from './store.ts';
import type { WorkState } from './tasks.ts';
/** Which user a call acts for. */
export interface RecordTarget {
    readonly store: RecordStore;
    readonly zone: string;
    /** The assistant's own settings: the usual reminder lead and the quiet hours. */
    readonly assistant: Pick<AssistantSettings, 'reminderLeadMinutes' | 'quietStart' | 'quietEnd' | 'tempQuietFrom' | 'tempQuietUntil'>;
    /** Whether WeChat can take a reminder now. */
    readonly chat?: boolean;
    /** Whether the call's turn holds a message from the user, which alone may ask for quiet hours. */
    readonly fromUser?: boolean;
}
/** What the tools need from the policy. */
export interface RecordToolDeps {
    target(agent: AgentLike | undefined): RecordTarget | undefined;
    settings(agent: AgentLike | undefined): SharedSettings;
    /** Where a worker stands, when the host has seen it lately; a task given that worker takes it. */
    workState?(worker: string): WorkState | undefined;
}
/** Tools only the assistant conversation has: deleting a whole record, what it knows about them, how it talks, and the task board. */
export declare const ASSISTANT_ONLY_TOOLS: readonly string[];
/** @returns a pending-call card with a plain title; the user reads it in the conversation. */
export declare function card(title: string, kind?: 'read' | 'other'): {
    card: "generic";
    title: string;
    kind: "read" | "other";
};
/**
 * Build the tools a role has.
 * @param role - `assistant` has them all; `worker` has all but {@link ASSISTANT_ONLY_TOOLS}.
 * @param deps - the target, settings, and reminder service.
 * @returns tool definitions to register in the preset's scope.
 */
export declare function recordTools(role: 'assistant' | 'worker', deps: RecordToolDeps): unknown[];
