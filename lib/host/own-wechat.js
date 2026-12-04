/**
 * The assistant's own copy of im-robot (`vendor/im-robot`).
 *
 * It runs while its row is on (`im-robot.ts`), with its accounts in this package's
 * data folder and no service or event of its own, so an installed im-robot and the
 * assistant never see each other's accounts, whichever version is installed and
 * whether either is on or off.
 *
 * It answers WeChat on its own only for turns a WeChat message started; everything
 * else reaches WeChat through the router's `im_route`, so nothing goes twice, and
 * a reply that is only the silent marker never goes at all.
 * @module dsh-assisstant/host/own-wechat
 */
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { WechatAdapter } from '../../vendor/im-robot/channels/wechat/index.js';
import { DEFAULT_REPLY_MAX_CHARS, ImRobot } from '../../vendor/im-robot/service.js';
import { BindingStore } from '../../vendor/im-robot/store.js';
import { PRESET_ID } from "../shared/settings.js";
import { SILENT_REPLY } from "../shared/silent.js";
/** The services the copy needs before it can start. */
export const WECHAT_SERVICES = ['credentials', 'sessionController'];
/**
 * Start the copy and resume its accounts, until the context ends.
 * @param ctx - a context with {@link WECHAT_SERVICES}.
 * @param options - the folder and the callbacks.
 * @returns the running copy.
 */
export function startWechat(ctx, options) {
    const host = ctx;
    const optional = (name) => () => host.get(name);
    const robot = new ImRobot({
        credentials: host.credentials,
        sessionController: host.sessionController,
        agentPresets: optional('agentPresets'),
        logger: host.logger,
        // A reference is a branded string; the names im-robot builds are always well formed.
        credentialRef: name => name,
        emitStatus: options.status,
        emitInbound: async (sessionId) => { options.inbound(sessionId); },
        commands: optional('commands'),
        sessionProjections: optional('sessionProjections'),
        attachments: optional('attachments'),
        fileUploads: optional('fileUploads'),
    }, {
        presets: [PRESET_ID],
        replyMaxChars: DEFAULT_REPLY_MAX_CHARS,
        autoPush: false,
        silentReply: SILENT_REPLY,
        store: new BindingStore(options.directory),
        adapters: [new WechatAdapter()],
    });
    ctx.effect(() => () => robot.dispose());
    host.on('session/event', (session, event) => robot.observe(session.id, event), { global: true });
    robot.start();
    return robot;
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
export function adoptAccounts(shared, own, assistants) {
    let moved = 0;
    for (const id of assistants) {
        const from = join(shared, `${id}.json`);
        const to = join(own, `${id}.json`);
        if (!existsSync(from) || existsSync(to))
            continue;
        mkdirSync(own, { recursive: true, mode: 0o700 });
        renameSync(from, to);
        moved += 1;
    }
    return moved;
}
