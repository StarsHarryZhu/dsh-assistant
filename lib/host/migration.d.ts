import type { Person } from '../shared/settings.ts';
/** Retry safely even if the schedule was committed just before an interruption. */
export declare function migrateSchedule(cwd: string, beforeImport?: () => void): boolean;
export declare class WorkspaceMigration {
    private readonly warn;
    private readonly beforeImport;
    private readonly layout;
    constructor(file: string, warn: (message: string) => void, beforeImport: (person: Person) => void);
    prepare(person: Person): void;
}
