/**
 * The assistant's own copy of im-robot (`vendor/im-robot`).
 *
 * It runs while its row is on (`im-robot.ts`), with its accounts in this package's
 * data folder and no service or event of its own, so an installed im-robot and the
 * assistant never see each other's accounts, whichever version is installed and
 * whether either is on or off.
 *
 * Only turns containing a WeChat input reply there automatically. The assistant
 * chooses the destination of later replies with `im_route`. Scheduled reminders
 * and window notices use the host's separate send path.
 * @module dsh-assisstant/host/own-wechat
 */

import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { Context, EventOptions } from '@deepseek-ai/cordis'
import { WechatAdapter } from '../../vendor/im-robot/channels/wechat/index.js'
import { DEFAULT_REPLY_MAX_CHARS, ImRobot } from '../../vendor/im-robot/service.js'
import type { ServiceHost } from '../../vendor/im-robot/service.js'
import { BindingStore } from '../../vendor/im-robot/store.js'
import { PRESET_ID } from '../shared/settings.ts'
import { SILENT_REPLY } from '../shared/silent.ts'
import { guarded } from './service.ts'
import type { ImBindingStatus, ImRobotLike } from './types.ts'

// Use exactly the same request-id parser as the delivery tracker.
export { bindingOfRequest } from '../../vendor/im-robot/turns.js'

/** The services the copy needs before it can start. */
export const WECHAT_SERVICES = ['credentials', 'sessionController']

/** What the copy reads of the host, beyond what cordis types. */
interface HostContext {
  readonly credentials: ServiceHost['credentials']
  readonly sessionController: ServiceHost['sessionController']
  readonly logger: ServiceHost['logger']
  get(name: string): unknown
  on(name: 'session/event', listener: (session: { readonly id: string }, event: Parameters<ImRobot['observe']>[1]) => void, options: EventOptions): () => void
}

/** What the copy tells this package. */
export interface OwnWechatOptions {
  /** Where the accounts' state files live; their secrets stay in the host's credentials. */
  readonly directory: string
  /** A binding changed. */
  readonly status: (bindingId: string, status: ImBindingStatus) => void
  /** A follow-up tool call may carry incidental text. Preserve the original answer. */
  readonly choosingRoute: (sessionId: string) => boolean
}

/**
 * Start the copy and resume its accounts, until the context ends.
 * @param ctx - a context with {@link WECHAT_SERVICES}.
 * @param options - the folder and the callbacks.
 * @returns the running copy.
 */
export function startWechat(ctx: Context, options: OwnWechatOptions): ImRobotLike {
  const host = ctx as unknown as HostContext
  const optional = <T>(name: string) => (): T => host.get(name) as T
  const robot = new ImRobot({
    credentials: host.credentials,
    sessionController: host.sessionController,
    agentPresets: optional('agentPresets'),
    logger: host.logger,
    // A reference is a branded string; the names im-robot builds are always well formed.
    credentialRef: name => name,
    emitStatus: options.status,
    // Receipt can precede admission by a full turn, or be a local command.
    emitInbound: async () => {},
    commands: optional('commands'),
    attachments: optional('attachments'),
    fileUploads: optional('fileUploads'),
  }, {
    presets: [PRESET_ID],
    replyMaxChars: DEFAULT_REPLY_MAX_CHARS,
    autoPush: false,
    silentReply: SILENT_REPLY,
    store: new BindingStore(options.directory),
    adapters: [new WechatAdapter()],
  })
  ctx.effect(() => () => robot.dispose())
  host.on('session/event', guarded(message => ctx.logger.warn(message), 'WeChat turn', (session, event) => {
    if (event.type === 'assistant/message' && options.choosingRoute(session.id)) return
    robot.observe(session.id, event)
  }), { global: true })
  robot.start()
  return robot
}

/**
 * Take over the accounts earlier versions kept in an installed im-robot's
 * folder, so nobody has to scan again. They move rather than being copied: two
 * robots on one account would both answer it.
 * @param shared - the installed plugin's data folder.
 * @param own - this package's folder for its copy.
 * @param assistants - the assistants' ids, which are their binding ids.
 * @returns how many accounts moved.
 */
export function adoptAccounts(shared: string, own: string, assistants: readonly string[]): number {
  let moved = 0
  for (const id of assistants) {
    const from = join(shared, `${id}.json`)
    const to = join(own, `${id}.json`)
    if (!existsSync(from) || existsSync(to)) continue
    mkdirSync(own, { recursive: true, mode: 0o700 })
    renameSync(from, to)
    moved += 1
  }
  return moved
}
