/**
 * The bridge between the page's WeChat requests and the assistant's own im-robot.
 *
 * The page writes a request into the settings row (`wechatRequest`, a new
 * nonce each time); this class runs it against the robot and reports every
 * state back through `writeState`, which the page reads to draw the QR code
 * and the binding status. A person's binding id is their person id.
 * @module dsh-assisstant/host/wechat-link
 */
import type { Person, WechatRequest, WechatState } from '../shared/settings.ts';
import type { ImBindingStatus, ImRobotLike } from './types.ts';
/** What the link needs from the plugin. */
export interface WechatLinkDeps {
    /** The assistant's own im-robot, or undefined while the host services it needs are not up. */
    robot(): ImRobotLike | undefined;
    /** The current assistant list. */
    people(): readonly Person[];
    /** Store one person's state; null removes it. */
    writeState(personId: string, state: WechatState | null): Promise<void>;
    /** One person's stored state. */
    readState(personId: string): WechatState | undefined;
    /** Report an unexpected failure. */
    warn(message: string): void;
    /** An account has just been bound to this conversation, first or again. */
    bound?(personId: string, sessionId: string): void;
    now?(): number;
}
/** Plain-language reasons shown on the page. */
export declare const REASONS: {
    readonly noRobot: "微信组件没有运行。应用刚打开的话，请等几秒再试；如果关掉了，请到左侧「插件」里的「助理」，打开「IM 机器人」。";
    readonly noSession: "这个助理的对话还没建好，请稍等几秒再绑定。";
    readonly unknown: "绑定没有成功，请再试一次。";
    readonly failed: "操作没有成功，请再试一次。";
};
/** @returns a plain-language reason followed by the error itself, so that a failure never hides what went wrong. */
export declare function reasonWith(reason: string, error: unknown): string;
/** Runs WeChat requests, one login at a time per person. */
export declare class WechatLink {
    private readonly deps;
    private readonly logins;
    private lastNonce;
    constructor(deps: WechatLinkDeps);
    private now;
    /**
     * Treat a request as already handled: the one stored before a restart must
     * not start a new login when the plugin loads.
     * @param request - the stored request, if any.
     */
    seen(request: WechatRequest | undefined): void;
    /**
     * Act on a request once; a repeated nonce is ignored.
     * @param request - the stored request.
     * @returns a promise for tests; callers need not await it.
     */
    handle(request: WechatRequest | undefined): Promise<void>;
    /**
     * Mirror a status report into a bound person's stored state;
     * other states (a login in progress, unbound) are left alone.
     */
    syncStatus(personId: string, status: ImBindingStatus): Promise<void>;
    /** The robot has just come up: a notice about an operation it could not run before no longer holds. */
    ready(personId: string): Promise<void>;
    /** The robot is not running: a bound account is not connected, and the page says why. */
    stopped(personId: string): Promise<void>;
    /** Merge fields into a bound person's state, keeping what the page already shows. */
    private merge;
    /**
     * Run one per-binding operation and merge its result.
     * @param personId - the binding.
     * @param label - for the warning when it throws.
     * @param run - the operation.
     */
    private operate;
    /** Restart a binding's connection now. */
    private reconnect;
    /** Check a binding's connection and store the outcome. */
    private diagnose;
    /** Change a binding's send mode or command handling. */
    private setOptions;
    /** Abort a running login for one person. */
    private stopLogin;
    /** Run a QR login and bind the person's conversation when it succeeds. */
    private bind;
    /** Remove a person's binding. */
    unbind(personId: string): Promise<void>;
    /** Forget a removed person entirely: binding, credentials, and stored state. */
    forget(personId: string, strict?: boolean): Promise<void>;
    /** Abort every running login. */
    dispose(): void;
}
