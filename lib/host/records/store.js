/**
 * The record files of one user's workspace, in its assistant folder
 * (`.assistant/`). Every path stays inside that folder: names from the model
 * pass through `folderName`, which leaves
 * no separators. A write goes to a temporary file first, so a crash never
 * leaves half a file; each tool reads, edits, and writes without yielding, so
 * two calls in this process cannot overwrite each other.
 * @module dsh-assisstant/host/records/store
 */
import { lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readOptionalText, readText, writeText } from "../files.js";
import { folderName } from "../../shared/settings.js";
import { ASSISTANT_FOLDER, OLD_TASKS_FILE, TASKS_FILE } from "../../shared/files.js";
/** Longest name of a list, log, or project. */
export const MAX_NAME_CHARS = 60;
/** @returns the workspace-relative file of a named record: `lists/买菜.md`. */
export function namedFile(folder, name) {
    return join(folder, `${folderName(name.trim().slice(0, MAX_NAME_CHARS))}.md`);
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
    /** Use for read-modify-write operations, where only a missing file can start empty. */
    readForChange(path) {
        if (path === TASKS_FILE) {
            if (lstatSync(join(this.root, OLD_TASKS_FILE), { throwIfNoEntry: false })) {
                throw new Error('Unresolved tasks.md migration. Check the original task file and migration warnings before editing.');
            }
            const entry = lstatSync(join(this.root, path), { throwIfNoEntry: false });
            if (entry && !entry.isFile())
                throw new Error('Expected a regular tasks.json file.');
        }
        return readOptionalText(join(this.root, path));
    }
    /** Replace the file, creating its folder. */
    write(path, text) {
        writeText(join(this.root, path), text);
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
            return this.namesForChange(folder);
        }
        catch {
            return [];
        }
    }
    /** A failed listing must not mark a daily cleanup as finished. */
    namesForChange(folder) {
        try {
            return readdirSync(join(this.root, folder)).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3)).sort();
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return [];
            throw error;
        }
    }
}
