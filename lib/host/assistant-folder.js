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
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ASSISTANT_FOLDER, CALENDAR_FILE, INBOX_FOLDER, OLD_CALENDAR_FILE, PROFILE_FILE, TASKS_FILE, TEMP_FOLDER } from "../shared/files.js";
import { LISTS_FOLDER } from "./records/lists.js";
import { LOGS_FOLDER } from "./records/logs.js";
import { MEMO_FILE } from "./records/memos.js";
import { PERSONA_FILE } from "./records/persona.js";
import { PROJECTS_FOLDER } from "./records/projects.js";
/** The chat app whose inbox the folder holds. */
export const WECHAT_FOLDER = 'WeChat';
/** The folders made inside the assistant folder, relative to it. */
export const ASSISTANT_SUBFOLDERS = [join(INBOX_FOLDER, WECHAT_FOLDER), TEMP_FOLDER, LISTS_FOLDER, LOGS_FOLDER, PROJECTS_FOLDER];
/** @returns the assistant folder of a workspace. */
export function assistantFolder(cwd) {
    return join(cwd, ASSISTANT_FOLDER);
}
/**
 * Make the assistant folder and its subfolders where any is missing.
 * @param cwd - the workspace.
 * @returns whether anything had to be made; false when the workspace itself is gone.
 */
export function ensureAssistantFolder(cwd) {
    if (!existsSync(cwd))
        return false;
    const root = assistantFolder(cwd);
    let made = false;
    for (const folder of ASSISTANT_SUBFOLDERS) {
        const path = join(root, folder);
        if (existsSync(path))
            continue;
        mkdirSync(path, { recursive: true });
        made = true;
    }
    return made;
}
/** The files earlier versions kept in the workspace itself, moved to the same name in the assistant folder. */
const ROOT_FILES = [CALENDAR_FILE, TASKS_FILE, PROFILE_FILE, PERSONA_FILE, MEMO_FILE, `${OLD_CALENDAR_FILE}.migrated`];
/** Folders whose Markdown files move to the folder of the same name inside the assistant folder; anything else in them stays. */
const ROOT_RECORD_FOLDERS = [LISTS_FOLDER, LOGS_FOLDER, PROJECTS_FOLDER];
/** Finder's view settings, which never keep a folder from being empty. */
const FINDER_FILE = '.DS_Store';
/** Folders whose files all move into the assistant folder's `temp/`: earlier versions' pictures and chat files from before the inbox. */
const ROOT_TEMP_FOLDERS = ['exports', 'temp'];
/**
 * Move what an assistant of an earlier version kept in the workspace into the
 * assistant folder. Nothing is overwritten: a file whose name is already taken
 * there stays where it was. Subfolders of `projects/`, where workers put their
 * documents, stay; so does every file that is not a record. A folder left empty
 * is removed.
 * @param cwd - the workspace.
 * @returns what moved and what stayed.
 */
export function moveIntoAssistantFolder(cwd) {
    const moved = [];
    const kept = [];
    const root = assistantFolder(cwd);
    const move = (from, to) => {
        const source = join(cwd, from);
        const target = join(root, to);
        if (existsSync(target)) {
            kept.push(from);
            return;
        }
        mkdirSync(join(target, '..'), { recursive: true });
        renameSync(source, target);
        moved.push(from);
    };
    const files = (folder) => {
        try {
            return readdirSync(join(cwd, folder)).filter(name => name !== FINDER_FILE && statSync(join(cwd, folder, name)).isFile());
        }
        catch {
            return [];
        }
    };
    // Finder's own `.DS_Store` does not keep a folder: it is only the folder's view settings.
    const dropIfEmpty = (folder) => {
        try {
            const left = readdirSync(join(cwd, folder));
            if (!left.every(name => name === FINDER_FILE))
                return;
            rmSync(join(cwd, folder, FINDER_FILE), { force: true });
            rmdirSync(join(cwd, folder));
        }
        catch {
            // Gone already, or not empty after all.
        }
    };
    for (const name of ROOT_FILES) {
        if (isFile(join(cwd, name)))
            move(name, name);
    }
    for (const folder of ROOT_RECORD_FOLDERS) {
        for (const name of files(folder).filter(name => name.endsWith('.md')))
            move(join(folder, name), join(folder, name));
        dropIfEmpty(folder);
    }
    let apps = [];
    try {
        apps = readdirSync(join(cwd, INBOX_FOLDER)).filter(name => statSync(join(cwd, INBOX_FOLDER, name)).isDirectory());
    }
    catch {
        // No inbox yet.
    }
    for (const app of apps) {
        const folder = join(INBOX_FOLDER, app);
        for (const name of files(folder))
            move(join(folder, name), join(folder, name));
        dropIfEmpty(folder);
    }
    if (apps.length > 0)
        dropIfEmpty(INBOX_FOLDER);
    for (const folder of ROOT_TEMP_FOLDERS) {
        for (const name of files(folder))
            move(join(folder, name), join(TEMP_FOLDER, name));
        dropIfEmpty(folder);
    }
    return { moved, kept };
}
/** @returns whether the path is a regular file. */
function isFile(path) {
    try {
        return statSync(path).isFile();
    }
    catch {
        return false;
    }
}
/**
 * Which assistants have their files in the assistant folder already, kept in
 * this package's data folder so the move from an earlier version's layout
 * happens once: a user's own `projects/plan.md` written later must never be
 * taken in.
 */
export class FolderLayout {
    file;
    done;
    /** @param file - the JSON file that remembers the assistants. */
    constructor(file) {
        this.file = file;
        let stored;
        try {
            stored = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch {
            stored = undefined;
        }
        const ids = stored?.laidOut;
        this.done = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
    }
    /** @returns whether this assistant still has to be looked at. */
    pending(id) {
        return !this.done.has(id);
    }
    /** Remember an assistant as laid out. */
    mark(id) {
        if (this.done.has(id))
            return;
        this.done.add(id);
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, `${JSON.stringify({ laidOut: [...this.done].sort() }, null, 2)}\n`);
    }
}
