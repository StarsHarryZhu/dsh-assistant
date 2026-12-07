/**
 * Edits of `tasks.md`, the task board: the assistant conversation's (`task_set`)
 * and the user's from the board (archive, restore, delete). Pure: text in, text
 * out. The format is `shared/tasks.ts`'s.
 *
 * A finished task is the user's (the user's choice, 2026-12-07): the
 * conversation may reopen it, but only the user archives or deletes it, and an
 * archived one is left alone.
 * @module dsh-assisstant/host/records/tasks
 */
import type { Task } from '../../shared/tasks.ts';
/** What the conversation asks of the board. */
export interface TaskEdit {
    readonly action: 'add' | 'change' | 'remove';
    /** The task, by its id ("#a1b2") or title; for change and remove. */
    readonly match?: string | undefined;
    readonly title?: string | undefined;
    readonly detail?: string | undefined;
    readonly status?: 'todo' | 'working' | 'done' | undefined;
    /** The worker's session id; an empty string clears it. */
    readonly worker?: string | undefined;
}
/** What the user asks of the board. */
export type BoardAction = 'archive' | 'unarchive' | 'delete';
/** The outcome: the new text and the task touched, or why not. */
export type TaskResult = {
    readonly ok: true;
    readonly text: string;
    readonly task: Task;
    readonly cut: boolean;
} | {
    readonly ok: false;
    readonly message: string;
};
/**
 * Apply the conversation's edit.
 * @param text - the file, undefined when absent.
 * @param edit - the edit.
 * @param now - the current instant.
 * @param random - a source of numbers in [0, 1), for a new id.
 * @returns the outcome.
 */
export declare function editTasks(text: string | undefined, edit: TaskEdit, now: number, random?: () => number): TaskResult;
/**
 * Apply the user's action from the board.
 * @param text - the file, undefined when absent.
 * @param action - archive (a done task), unarchive (an archived one), or delete (any).
 * @param id - the task's id.
 * @returns the new text, or undefined when there is nothing to do.
 */
export declare function boardAction(text: string | undefined, action: BoardAction, id: string): string | undefined;
/** @returns one task as the model reads it: `#a1b2 working "查机票" (worker session-…)`. */
export declare function taskLine(task: Task): string;
/**
 * The board as the model reads it: what is not done yet, and how many are done.
 * @param text - the file, undefined when absent.
 * @returns plain English.
 */
export declare function openTasksText(text: string | undefined): string;
