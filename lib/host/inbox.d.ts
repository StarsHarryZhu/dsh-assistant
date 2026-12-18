/**
 * The chat inbox: the folder `IM/<app>/` in the workspace's assistant folder
 * (`.assistant/IM/WeChat/`), where what the user sends from a chat app lands
 * (im-robot saves it there), kept for the days the assistant's settings say and
 * then removed. Nobody works on a file in place: whoever needs one copies it out
 * to a folder of the workspace first, so the inbox can be cleared without
 * losing work. The assistant folder's `temp/` (pictures the assistant made, and
 * chat files from before the inbox existed) is copied out the same way.
 * Earlier versions kept the inbox in the workspace itself; their paths, which
 * older messages still show, are read as the new ones.
 * @module dsh-assisstant/host/inbox
 */
import { INBOX_FOLDER } from '../shared/files.ts';
export { INBOX_FOLDER };
/** @returns WeChat's inbox folder in a workspace. */
export declare function wechatFolder(cwd: string): string;
/**
 * Where a file named in a message is now: a path from the workspace or a full
 * path, as the assistant folder has it or as an earlier version wrote it, or a
 * bare name in WeChat's inbox.
 * @param root - the workspace folder.
 * @param file - the file as named.
 * @returns its full path.
 */
export declare function inboxPath(root: string, file: string): string;
/**
 * Remove the files in a chat folder older than `keepDays`, by when they were
 * saved. Only plain files directly in the folder go; links and folders stay.
 * @param folder - one chat app's inbox folder.
 * @param keepDays - days to keep; 0 keeps everything.
 * @param now - epoch milliseconds.
 * @returns how many files were removed.
 */
export declare function pruneOldFiles(folder: string, keepDays: number, now: number, owns?: (name: string) => boolean): number;
/**
 * The name a copy gets: the name the file was sent with, without the time the
 * inbox put in front, unless that leaves only a generic name (`image.jpg`).
 * @param saved - the name in the inbox.
 * @returns the copy's name.
 */
export declare function copyName(saved: string): string;
/** A copy's result, for the model. */
export interface CopyOutcome {
    ok: boolean;
    message: string;
}
/**
 * Copy a file out of the chat inbox (or the assistant folder's `temp/`) into a
 * folder of the workspace, or of a standard workspace the assistant took over,
 * under a free name. The original stays for the inbox's own clean-up.
 * @param root - the workspace folder.
 * @param file - the file: its path from the workspace, its full path, or its name in WeChat's inbox.
 * @param to - a folder inside the workspace and outside the assistant folder, or by its full path inside a taken-over workspace; created when missing.
 * @param others - the standard workspaces the assistant took over, as real folders.
 * @returns where the copy went, or why there is none.
 */
export declare function copyFromInbox(root: string, file: string, to: string, others?: readonly string[]): CopyOutcome;
