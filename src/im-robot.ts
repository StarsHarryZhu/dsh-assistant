/**
 * The assistant's im-robot row: WeChat for its conversations, from the copy in
 * `vendor/im-robot`.
 *
 * It is a row of its own so the Plugins page lists it and can switch it off; the
 * settings row does the work (`host/own-wechat.ts`), since it knows the
 * assistants. It is never an installed im-robot, and while it is off none stands
 * in for it.
 * @module dsh-assisstant/im-robot
 */

import type { Context } from '@deepseek-ai/cordis'
import { WECHAT_SERVICES } from './host/own-wechat.ts'
import type { AssistantService } from './host/service.ts'

export const name = 'dsh-assisstant-wechat'
export const inject = ['dshAssisstant', ...WECHAT_SERVICES]

/**
 * Run the copy until this row ends.
 * @param ctx - the row's context.
 */
export function apply(ctx: Context): void {
  (ctx as unknown as { readonly dshAssisstant: AssistantService }).dshAssisstant.runWechat(ctx)
}
