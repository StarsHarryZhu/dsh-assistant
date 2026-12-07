/**
 * The task board's requests: what the user does to a task on the board
 * (archive a done task, restore an archived one, delete one), written by the
 * page into the settings row and carried out here on `tasks.md`. The page reads
 * the file itself, so nothing is written back.
 * @module dsh-assisstant/host/board
 */
import type { BoardRequest, Person } from '../shared/settings.ts';
/** What the requests need from the plugin. */
export interface BoardRequestsDeps {
    people(): readonly Person[];
    warn(message: string): void;
}
/** Carries out each task board request once. */
export declare class BoardRequests {
    private readonly deps;
    private lastNonce;
    constructor(deps: BoardRequestsDeps);
    /** Remember a request already there at start, so it is not carried out again. */
    seen(request: BoardRequest | undefined): void;
    /**
     * Carry out a request once; a repeated nonce is ignored, and so is a task
     * that is gone or not in the state the action needs.
     * @param request - the stored request.
     */
    handle(request: BoardRequest | undefined): void;
}
