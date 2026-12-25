/**
 * The assistant's own copy of complete-subagent (`vendor/complete-subagent`).
 *
 * It runs while its row is on (`complete-subagent.ts`), keeps its files in this
 * package's data folder, and registers its tools and prompt texts only in the two
 * hidden presets, where they stand in front of any global tool of the same name.
 * The presets stay claimed and the fence refuses {@link DELEGATION_TOOLS} while the
 * copy is off, so an installed complete-subagent serves every other session and
 * never the assistant's, whichever version it is and whether either is on or off.
 * @module dsh-assisstant/host/own-subagents
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { readJson } from './files.ts'
import type { Context } from '@deepseek-ai/cordis'
import { embed, inject } from '../../vendor/complete-subagent/index.js'
import type { EmbeddedSubagents, WorkerRequest } from '../../vendor/complete-subagent/index.js'
import type { ModelNote } from '../../vendor/complete-subagent/host/notes.js'
import { claimPresets } from '../../vendor/complete-subagent/host/scope.js'
import type { Terms } from '../../vendor/complete-subagent/host/terms.js'
import { PRESET_ID, WORKER_PRESET_ID } from '../shared/settings.ts'
import type { WorkerModel } from '../shared/settings.ts'
import type { AgentLike } from './types.ts'

/** The services the copy needs before it can start. */
export const SUBAGENT_SERVICES: readonly string[] = inject

/**
 * What the copy calls the roles in every text a model reads (the user's naming, 2026-12-11): the
 * agents it starts are workers, the one that starts them is the assistant.
 */
export const WORKER_TERMS: Terms = { agent: 'worker', agents: 'workers', lead: 'the assistant', switchTool: 'switch_worker_model' }

/**
 * Every tool a complete-subagent may register, which must not stand in for the copy while that is off: the
 * copy's own names, and an installed one's for the model switch.
 */
export const DELEGATION_TOOLS: readonly string[] = [
  'delegate', 'delegate_fork', 'request_write_access', 'answer_write_request', 'grant_write_access', 'revoke_write_access',
  'model_notes_set', 'switch_worker_model', 'switch_child_model',
]

/**
 * Keep installed copies away from the assistant's presets, whether the own copy runs or not.
 * @returns ends the claim.
 */
export const claimOwnPresets = (): (() => void) => claimPresets([PRESET_ID, WORKER_PRESET_ID])

/** Runs the copy and puts its tools into each preset, whichever of the two comes up first. */
export class OwnSubagents {
  private copy: EmbeddedSubagents | undefined
  private models: readonly WorkerModel[] = []
  /** The presets that are up, each with what to call when the copy comes or goes. */
  private readonly presets = new Map<Context, () => void>()

  /** @param directory - where the copy keeps its workers' bindings and the model notes. */
  constructor(
    private readonly directory: string,
    private readonly listed: (model: WorkerModel) => Promise<boolean>,
    private readonly modelsFor?: (sessionId: string) => readonly WorkerModel[],
  ) {}

  /** @returns whether the copy runs. */
  get running(): boolean {
    return this.copy !== undefined
  }

  /**
   * Start the copy, until the context ends.
   * @param ctx - a context with {@link SUBAGENT_SERVICES}.
   */
  start(ctx: Context): void {
    const copy = embed(ctx, {
      dataDirectory: this.directory,
      presets: [PRESET_ID, WORKER_PRESET_ID],
      childPreset: WORKER_PRESET_ID,
      // A worker may start nested workers, which cannot start any of their own, whatever the user's own depth setting.
      maxDepth: 2,
      // A forked worker would carry the whole lifelong conversation.
      withhold: { [PRESET_ID]: ['delegate_fork'] },
      terms: WORKER_TERMS,
      // The settings row has the models looked up itself (`model-research.ts`), so the assistant is never asked to.
      notesResearch: 'host',
      ...(this.modelsFor === undefined ? {} : { modelsFor: this.modelsFor }),
      // A worker may still hold a tool definition from before a settings change.
      canWriteNote: async model => await this.listed(model) && this.copy === copy
        && this.models.some(entry => entry.provider === model.provider && entry.model === model.model),
    })
    if (copy === undefined) return
    copy.setChildModels(this.models)
    this.copy = copy
    // The presets first stop refusing the names, then get the tools.
    for (const [preset, changed] of this.presets) {
      changed()
      copy.mount(preset)
    }
    ctx.effect(() => () => {
      if (this.copy !== copy) return
      this.copy = undefined
      for (const changed of this.presets.values()) changed()
    })
  }

  /**
   * Offer the tools to one preset's agents, until the preset's context ends.
   * @param preset - the context of a plugin mounted in the preset, with `tools` and `systemPrompt`.
   * @param changed - called whenever the copy has started, before its tools arrive, or stopped.
   */
  mount(preset: Context, changed: () => void = () => undefined): void {
    this.presets.set(preset, changed)
    preset.effect(() => () => { this.presets.delete(preset) })
    this.copy?.mount(preset)
  }

  /**
   * Start a worker of an assistant as `delegate` would, with no folder.
   * @param parent - the assistant's live agent.
   * @param request - the task and model choice. Automatic research inherits the conversation's model and effort.
   * @returns the worker's id.
   * @throws while the copy is off, or when the host refuses the start.
   */
  async startWorker(parent: AgentLike, request: WorkerRequest): Promise<string> {
    if (this.copy === undefined) throw new Error('the assistant\'s complete-subagent is off')
    return this.copy.startWorker(parent as never, request)
  }

  /** @returns the model notes table, or undefined while the copy is off. */
  notes(): readonly ModelNote[] | undefined {
    return this.copy?.notes()
  }

  /** Expire notes only through the embedded table, so its cached descriptions agree with disk. */
  removeNotes(keys: readonly string[]): void {
    if (this.copy === undefined) throw new Error('The model notes table is unavailable')
    this.copy.removeNotes(keys)
  }

  /** @param models - the models workers may run, in order. */
  setChildModels(models: readonly WorkerModel[]): void {
    this.models = models
    this.copy?.setChildModels(models)
  }
}

/** One stored binding's child and parent, or undefined for a file that is not one. */
function readBinding(path: string): { child: string; parent: string } | undefined {
  const value = readJson(path) as Record<string, unknown> | null | undefined
  const child = value?.child
  const parent = value?.parent
  return typeof child === 'string' && typeof parent === 'string' ? { child, parent } : undefined
}

/**
 * Take over what earlier versions kept in an installed complete-subagent's
 * folder: the bindings of the assistant's own workers and their nested workers, which a
 * woken worker still needs, and the model notes (copied, since they serve both).
 * @param shared - the installed plugin's data folder.
 * @param own - this package's folder for its copy.
 * @param conversations - the assistants' session ids.
 * @returns how many bindings moved.
 */
export function adoptWorkers(shared: string, own: string, conversations: ReadonlySet<string>): number {
  const notes = join(shared, 'model-notes.json')
  if (existsSync(notes) && !existsSync(join(own, 'model-notes.json'))) {
    mkdirSync(own, { recursive: true })
    copyFileSync(notes, join(own, 'model-notes.json'))
  }
  const from = join(shared, 'children')
  if (!existsSync(from)) return 0
  const parents = new Map<string, { parent: string; file: string }>()
  for (const file of readdirSync(from)) {
    const binding = file.endsWith('.json') ? readBinding(join(from, file)) : undefined
    if (binding !== undefined) parents.set(binding.child, { parent: binding.parent, file })
  }
  /** Whether a child's line of parents leads to one of the assistants' conversations. */
  const ours = (child: string): boolean => {
    let current = child
    for (let hop = 0; hop < 8; hop++) {
      const parent = parents.get(current)?.parent
      if (parent === undefined) return false
      if (conversations.has(parent)) return true
      current = parent
    }
    return false
  }
  let moved = 0
  for (const [child, { file }] of parents) {
    if (!ours(child)) continue
    const to = join(own, 'children')
    mkdirSync(to, { recursive: true })
    renameSync(join(from, file), join(to, file))
    moved += 1
  }
  return moved
}
