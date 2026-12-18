/**
 * The workspace's `.assistant/` folder, which holds everything the assistant
 * keeps for itself (the user's choice, 2026-12-13): the schedule, the task
 * board, the profile, the persona, memos, lists, logs, project records, the chat
 * inbox `IM/`, and `temp/`. It is made with the assistant, and made again,
 * silently, whenever it is found missing (the heartbeat looks each minute, the
 * policy before each model step), so a folder the user deleted by accident comes
 * back before the model next works. What it held is gone with it.
 *
 * Assistants from earlier versions kept these files in the workspace itself;
 * {@link moveIntoAssistantFolder} moves them in once.
 * @module dsh-assisstant/host/assistant-folder
 */
/** The chat app whose inbox the folder holds. */
export declare const WECHAT_FOLDER = "WeChat";
/** The folders made inside the assistant folder, relative to it. */
export declare const ASSISTANT_SUBFOLDERS: readonly string[];
/** @returns the assistant folder of a workspace. */
export declare function assistantFolder(cwd: string): string;
/**
 * Make the assistant folder and its subfolders where any is missing.
 * @param cwd - the workspace.
 * @returns whether anything had to be made; false when the workspace itself is gone.
 */
export declare function ensureAssistantFolder(cwd: string): boolean;
/** What a move did, for the log. */
export interface MoveOutcome {
    /** Paths from the workspace that moved. */
    readonly moved: readonly string[];
    /** Paths left where they were, because the assistant folder already had something by that name. */
    readonly kept: readonly string[];
}
/** Only the old schedule pictures and timestamped downloads are ours. */
export declare function inboxDownload(name: string): boolean;
export declare function temporaryAsset(name: string): boolean;
export declare function legacyDdl(text: string): boolean;
/**
 * Move what an assistant of an earlier version kept in the workspace into the
 * assistant folder. Nothing is overwritten: a file whose name is already taken
 * there stays where it was. Subfolders of `projects/`, where workers put their
 * documents, stay; so does every file that is not a record. A folder left empty
 * is removed.
 * @param cwd - the workspace.
 * @returns what moved and what stayed.
 */
export declare function moveIntoAssistantFolder(cwd: string): MoveOutcome;
/**
 * Which assistants have their files in the assistant folder already, kept in
 * this package's data folder so the move from an earlier version's layout
 * happens once: a user's own `projects/plan.md` written later must never be
 * taken in.
 */
export declare class FolderLayout {
    private readonly file;
    private readonly done;
    /** @param file - the JSON file that remembers the assistants. */
    constructor(file: string);
    /** @returns whether this assistant still has to be looked at. */
    pending(id: string): boolean;
    /** Remember an assistant as laid out. */
    mark(id: string): void;
}
