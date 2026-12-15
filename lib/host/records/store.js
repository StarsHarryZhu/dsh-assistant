/**
 * The record files of one user's workspace, in its assistant folder
 * (`.assistant/`). Every path stays inside that folder: names from the model
 * pass through `folderName`, which leaves
 * no separators. A write goes to a temporary file first, so a crash never
 * leaves half a file; each tool reads, edits, and writes without yielding, so
 * two calls in this process cannot overwrite each other.
 * @module dsh-assisstant/host/records/store
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { folderName } from "../../shared/settings.js";
import { ASSISTANT_FOLDER } from "../../shared/files.js";
/** Longest name of a list, log, or project. */
export const MAX_NAME_CHARS = 60;
/** @returns the workspace-relative file of a named record: `lists/买菜.md`. */
export function namedFile(folder, name) {
    return join(folder, `${folderName(name.trim().slice(0, MAX_NAME_CHARS))}.md`);
}
/** @returns a file's text, or undefined when it cannot be read (absent, a folder, no permission). */
export function readText(path) {
    try {
        return readFileSync(path, 'utf8');
    }
    catch {
        return undefined;
    }
}
/** @returns the record files of a workspace: those in its assistant folder. */
export function workspaceStore(cwd) {
    return new RecordStore(join(cwd, ASSISTANT_FOLDER));
}
/** One user's record files, under a root folder (a workspace's assistant folder; tests pass their own). */
export class RecordStore {
    root;
    constructor(root) {
        this.root = root;
    }
    /** @returns the file's text, or undefined when it cannot be read. */
    read(path) {
        return readText(join(this.root, path));
    }
    /** Replace the file, creating its folder. */
    write(path, text) {
        const target = join(this.root, path);
        mkdirSync(dirname(target), { recursive: true });
        const temporary = `${target}.${process.pid}.tmp`;
        writeFileSync(temporary, text);
        renameSync(temporary, target);
    }
    /** Delete the file if it exists. */
    remove(path) {
        rmSync(join(this.root, path), { force: true });
    }
    /** @returns when the file last changed, epoch milliseconds, or undefined when absent. */
    mtime(path) {
        try {
            return statSync(join(this.root, path)).mtimeMs;
        }
        catch {
            return undefined;
        }
    }
    /** @returns the names of the Markdown files in a folder, sorted, without the extension. */
    names(folder) {
        try {
            return readdirSync(join(this.root, folder)).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3)).sort();
        }
        catch {
            return [];
        }
    }
}
