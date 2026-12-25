/**
 * The standard workspaces an assistant takes over (the user's request,
 * 2026-12-14): the folders registered for the host's ordinary conversations,
 * where its workers may then work as in its own folder. Only the files: the
 * conversations in them stay the user's. This module picks them by the
 * assistant's settings, tells the assistant about them, and keeps them
 * registered as writable folders of its conversation, which is what lets the
 * assistant start workers in them and approve their writes there.
 * @module dsh-assisstant/host/takeover
 */
import type { Person } from '../shared/settings.ts';
import type { AssistantSettings, SandboxMode } from '../shared/settings.ts';
import type { SandboxPolicyLike, SessionLike, WorkspaceRegistryLike } from './types.ts';
/** One standard workspace an assistant took over. */
export interface StandardWorkspace {
    /** The real folder. */
    readonly path: string;
    /** Its name in the host's sidebar. */
    readonly title: string;
}
/** Existing assistants keep their data. Block a new overlapping root before creating anything. */
export declare function folderConflicts(people: readonly Person[]): Record<string, string>;
/**
 * The standard workspaces an assistant has taken over. A workspace whose folder
 * is gone is left out, and so is one that holds an assistant's own folder (this
 * one's or another's): its workers would reach that assistant's records.
 * @param settings - the assistant's choice.
 * @param registry - the host's workspace registry; without it there is none.
 * @param assistantFolders - every assistant's folder.
 * @param warn - report registry failures without granting access to an unresolved folder.
 * @returns the workspaces in the registry's order, by real folder, without repeats.
 */
export declare function takenOverWorkspaces(settings: Pick<AssistantSettings, 'takeover' | 'takeoverPaths'>, registry: WorkspaceRegistryLike | undefined, assistantFolders: readonly (string | undefined)[], warn?: (message: string) => void): StandardWorkspace[];
/**
 * What the assistant reads about the workspaces it took over.
 * @param workspaces - the workspaces.
 * @param mode - the assistant's permission.
 * @returns the context, or an empty string when it took over none.
 */
export declare function takeoverText(workspaces: readonly StandardWorkspace[], mode: SandboxMode): string;
/**
 * The taken-over folders registered as writable for each assistant
 * conversation. The host keeps such a registration only while the session it
 * names lives and saves none, so every new agent of the conversation registers
 * them again; a change of the settings shows at the conversation's next step.
 */
export declare class WritableRoots {
    private readonly policy;
    private readonly warn;
    private readonly held;
    /**
     * @param policy - the host's sandbox policy, when it has one.
     * @param warn - reports a folder the host refused.
     */
    constructor(policy: () => SandboxPolicyLike | undefined, warn: (message: string) => void);
    /**
     * Make a session's registrations the given folders.
     * @param session - the assistant conversation's live session.
     * @param folders - real folders.
     */
    sync(session: SessionLike, folders: readonly string[]): void;
    /** @returns the folders registered for a session. */
    folders(sessionId: string): string[];
    /** Remove the registrations of a session that ended; a newer session of the same conversation keeps its own. */
    forget(session: SessionLike): void;
    /** Remove every registration. */
    dispose(): void;
    private drop;
    private release;
}
