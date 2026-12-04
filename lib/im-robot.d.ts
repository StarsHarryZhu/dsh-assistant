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
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "dsh-assisstant-wechat";
export declare const inject: string[];
/**
 * Run the copy until this row ends.
 * @param ctx - the row's context.
 */
export declare function apply(ctx: Context): void;
