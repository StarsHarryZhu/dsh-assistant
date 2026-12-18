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
import type { Context } from '@deepseek-ai/cordis';
import type { ImBindingStatus, ImRobotLike } from './types.ts';
export { bindingOfRequest } from '../../vendor/im-robot/turns.js';
/** The services the copy needs before it can start. */
export declare const WECHAT_SERVICES: string[];
/** What the copy tells this package. */
export interface OwnWechatOptions {
    /** Where the accounts' state files live; their secrets stay in the host's credentials. */
    readonly directory: string;
    /** A binding changed. */
    readonly status: (bindingId: string, status: ImBindingStatus) => void;
    /** A follow-up tool call may carry incidental text. Preserve the original answer. */
    readonly choosingRoute: (sessionId: string) => boolean;
}
/**
 * Start the copy and resume its accounts, until the context ends.
 * @param ctx - a context with {@link WECHAT_SERVICES}.
 * @param options - the folder and the callbacks.
 * @returns the running copy.
 */
export declare function startWechat(ctx: Context, options: OwnWechatOptions): ImRobotLike;
/**
 * Take over the accounts earlier versions kept in an installed im-robot's
 * folder, so nobody has to scan again. They move rather than being copied: two
 * robots on one account would both answer it.
 * @param shared - the installed plugin's data folder.
 * @param own - this package's folder for its copy.
 * @param assistants - the assistants' ids, which are their binding ids.
 * @returns how many accounts moved.
 */
export declare function adoptAccounts(shared: string, own: string, assistants: readonly string[]): number;
