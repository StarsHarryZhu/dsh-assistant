/**
 * The task board's requests: what the user does to a task on the board
 * (ignore a failure, archive, restore, or delete a task), written by the
 * page into the settings row and carried out here on `tasks.json`. The page reads
 * the file itself, so nothing is written back.
 * @module dsh-assisstant/host/board
 */

import { TASKS_FILE } from '../shared/files.ts'
import type { BoardRequest, Person } from '../shared/settings.ts'
import { boardAction } from './records/tasks.ts'
import { workspaceStore } from './records/store.ts'

/** What the requests need from the plugin. */
export interface BoardRequestsDeps {
  people(): readonly Person[]
  warn(message: string): void
}

/** Carries out each task board request once. */
export class BoardRequests {
  private lastNonce: string | undefined

  constructor(private readonly deps: BoardRequestsDeps) {}

  /** Remember a request already there at start, so it is not carried out again. */
  seen(request: BoardRequest | undefined): void {
    if (request !== undefined) this.lastNonce = request.nonce
  }

  /**
   * Carry out a request once; a repeated nonce is ignored, and so is a task
   * that is gone or not in the state the action needs.
   * @param request - the stored request.
   */
  handle(request: BoardRequest | undefined): void {
    if (request === undefined || request.nonce === this.lastNonce) return
    this.lastNonce = request.nonce
    const person = this.deps.people().find(entry => entry.id === request.personId)
    if (person?.cwd === undefined) {
      this.deps.warn(`a task board request names an assistant without a folder (${request.personId})`)
      return
    }
    const store = workspaceStore(person.cwd)
    const next = boardAction(store.readForChange(TASKS_FILE), request.action, request.taskId)
    if (next !== undefined) store.write(TASKS_FILE, next)
  }
}
