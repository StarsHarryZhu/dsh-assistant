/**
 * The assistant's own copy of im-robot (`vendor/im-robot`).
 *
 * It runs while its row is on (`im-robot.ts`), with its accounts in this package's
 * data folder and no service or event of its own, so an installed im-robot and the
 * assistant never see each other's accounts, whichever version is installed and
 * whether either is on or off.
 *
 * It answers WeChat on its own only for turns a WeChat message started; everything
 * else reaches WeChat through the assistant's `im_route`, so nothing goes twice, and
 * a reply that is only the silent marker never goes at all.
 * @module dsh-assisstant/host/own-wechat
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ImBindingStatus, ImRobotLike } from './types.ts';
/** The services the copy needs before it can start. */
export declare const WECHAT_SERVICES: string[];
/** What the copy tells this package. */
export interface OwnWechatOptions {
    /** Where the accounts' state files live; their secrets stay in the host's credentials. */
    readonly directory: string;
    /** A binding changed. */
    readonly status: (bindingId: string, status: ImBindingStatus) => void;
    /** A message from WeChat is about to enter this conversation. */
    readonly inbound: (sessionId: string) => void;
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
