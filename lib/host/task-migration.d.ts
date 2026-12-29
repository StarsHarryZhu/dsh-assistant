import { type Task } from '../shared/tasks.ts';
/** Refuse ambiguous input rather than silently dropping a row during a one-time conversion. */
export declare function legacyTasks(text: string): Task[];
/** Independent of the older folder-layout flag. Also runs on newly imported workspaces. */
export declare function migrateTasks(cwd: string): void;
