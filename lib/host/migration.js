/** One-time workspace migration. Leave unrelated files and previous backups alone. */
import { linkSync, lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ASSISTANT_FOLDER, CALENDAR_FILE, OLD_CALENDAR_FILE } from "../shared/files.js";
import { parseDdl } from "../shared/ddl.js";
import { writeSchedule } from "../shared/schedule-store.js";
import { FolderLayout, ensureAssistantFolder, legacyDdl, moveIntoAssistantFolder } from "./assistant-folder.js";
import { readOptionalText } from "./files.js";
import { itemsFromDdl, scheduleForChange } from "./records/calendar.js";
import { migrateTasks } from "./task-migration.js";
import { workspaceStore } from "./records/store.js";
/** Retry safely even if the schedule was committed just before an interruption. */
export function migrateSchedule(cwd, beforeImport) {
    const source = join(cwd, OLD_CALENDAR_FILE);
    if (!lstatSync(source, { throwIfNoEntry: false })?.isFile())
        return false;
    const store = workspaceStore(cwd);
    const backup = join(store.root, `${OLD_CALENDAR_FILE}.migrated`);
    if (lstatSync(backup, { throwIfNoEntry: false }))
        return false;
    const old = readOptionalText(source);
    if (old === undefined || !legacyDdl(old) || !parseDdl(old).length)
        return false;
    const kept = scheduleForChange(store.readForChange(CALENDAR_FILE));
    const unmatched = [...kept];
    const items = itemsFromDdl(old, kept).filter(item => {
        const index = unmatched.findIndex(entry => entry.title === item.title && entry.kind === item.kind
            && entry.start === item.start && entry.end === item.end && isDeepStrictEqual(entry.repeat, item.repeat));
        if (index < 0)
            return true;
        unmatched.splice(index, 1);
        return false;
    });
    if (items.length) {
        // After the write, a crash would make the next attempt find only duplicates.
        // Persist the request to set up reminders before crossing that boundary.
        beforeImport?.();
        store.write(CALENDAR_FILE, writeSchedule([...kept, ...items]));
    }
    linkSync(source, backup);
    unlinkSync(source);
    return items.length > 0;
}
export class WorkspaceMigration {
    warn;
    beforeImport;
    layout;
    constructor(file, warn, beforeImport) {
        this.warn = warn;
        this.beforeImport = beforeImport;
        this.layout = new FolderLayout(file);
    }
    prepare(person) {
        const { cwd, id } = person;
        if (cwd === undefined)
            return;
        ensureAssistantFolder(cwd);
        if (!lstatSync(join(cwd, ASSISTANT_FOLDER), { throwIfNoEntry: false })?.isDirectory())
            return;
        if (this.layout.pending(id) && person.sessionId !== undefined) {
            const { kept } = moveIntoAssistantFolder(cwd);
            if (kept.length)
                this.warn(`Left conflicting workspace files in place for ${person.name}: ${kept.join(', ')}`);
            migrateSchedule(cwd, () => this.beforeImport(person));
        }
        this.layout.mark(id);
        try {
            migrateTasks(cwd);
        }
        catch (error) {
            this.warn('Could not migrate the task board of ' + person.name + ': ' + String(error));
        }
    }
}
