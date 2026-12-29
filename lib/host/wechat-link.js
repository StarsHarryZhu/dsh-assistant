/**
 * The bridge between the page's WeChat requests and the assistant's own im-robot.
 *
 * The page writes a request into the settings row (`wechatRequest`, a new
 * nonce each time); this class runs it against the robot and reports every
 * state back through `writeState`, which the page reads to draw the QR code
 * and the binding status. A person's binding id is their person id.
 * @module dsh-assisstant/host/wechat-link
 */
/** Plain-language reasons shown on the page. */
export const REASONS = {
    noRobot: '微信组件没有运行。应用刚打开的话，请等几秒再试；如果关掉了，请到左侧「插件」里的「助理」，打开「IM 机器人」。',
    noSession: '这个助理的对话还没建好，请稍等几秒再绑定。',
    unknown: '绑定没有成功，请再试一次。',
    failed: '操作没有成功，请再试一次。',
};
/** The longest error the page repeats. */
const ERROR_CHARS = 200;
/** @returns a plain-language reason followed by the error itself, so that a failure never hides what went wrong. */
export function reasonWith(reason, error) {
    const words = (error instanceof Error ? error.message : String(error)).trim();
    return words === '' ? reason : `${reason}原因：${words.length > ERROR_CHARS ? `${words.slice(0, ERROR_CHARS)}…` : words}`;
}
/** @returns the connection fields of an im-robot status, for merging into a stored bound state. */
function connection(status) {
    return {
        ...(status.user === undefined ? {} : { user: status.user }),
        ...(status.connected === undefined ? {} : { connected: status.connected }),
        lastError: status.lastError,
        ...(status.sendMode === undefined ? {} : { sendMode: status.sendMode }),
        ...(status.commands === undefined ? {} : { commands: status.commands }),
    };
}
/** Map one im-robot login state to the stored state. */
function stored(state, now) {
    switch (state.status) {
        case 'qr': return { status: 'qr', qr: state.qr, expiresAt: state.expiresAt, updatedAt: now };
        case 'scanned': return { status: 'scanned', updatedAt: now };
        case 'bound': return { status: 'bound', boundAt: now, user: state.user, connected: true, updatedAt: now };
        default: return { status: state.status, reason: state.reason, updatedAt: now };
    }
}
/** Runs WeChat requests, one login at a time per person. */
export class WechatLink {
    deps;
    logins = new Map();
    lastNonce;
    constructor(deps) {
        this.deps = deps;
    }
    now() {
        return (this.deps.now ?? Date.now)();
    }
    /**
     * Treat a request as already handled: the one stored before a restart must
     * not start a new login when the plugin loads.
     * @param request - the stored request, if any.
     */
    seen(request) {
        if (request !== undefined)
            this.lastNonce = request.nonce;
    }
    /**
     * Act on a request once; a repeated nonce is ignored.
     * @param request - the stored request.
     * @returns a promise for tests; callers need not await it.
     */
    handle(request) {
        if (request === undefined || request.nonce === this.lastNonce)
            return Promise.resolve();
        this.lastNonce = request.nonce;
        switch (request.action) {
            case 'bind': return this.bind(request.personId);
            case 'unbind': return this.unbind(request.personId);
            case 'reconnect': return this.reconnect(request.personId);
            case 'diagnose': return this.diagnose(request.personId);
            case 'options': return this.setOptions(request.personId, request.options ?? {});
            default:
                this.stopLogin(request.personId);
                return this.deps.writeState(request.personId, null);
        }
    }
    /**
     * Mirror a status report into a bound person's stored state;
     * other states (a login in progress, unbound) are left alone.
     */
    syncStatus(personId, status) {
        const current = this.deps.readState(personId);
        if (current?.status !== 'bound' || !status.bound)
            return Promise.resolve();
        return this.merge(personId, connection(status));
    }
    /** The robot has just come up: a notice about an operation it could not run before no longer holds. */
    ready(personId) {
        return this.deps.readState(personId)?.notice === undefined ? Promise.resolve() : this.merge(personId, { notice: undefined });
    }
    /** The robot is not running: a bound account is not connected, and the page says why. */
    stopped(personId) {
        const current = this.deps.readState(personId);
        if (current?.notice === REASONS.noRobot && current.connected === false)
            return Promise.resolve();
        return this.merge(personId, { connected: false, notice: REASONS.noRobot });
    }
    /** Merge fields into a bound person's state, keeping what the page already shows. */
    merge(personId, patch) {
        const current = this.deps.readState(personId);
        if (current?.status !== 'bound')
            return Promise.resolve();
        const next = { ...current, ...patch, updatedAt: this.now() };
        for (const key of Object.keys(next))
            if (next[key] === undefined)
                delete next[key];
        return this.deps.writeState(personId, next);
    }
    /**
     * Run one per-binding operation and merge its result.
     * @param personId - the binding.
     * @param label - for the warning when it throws.
     * @param run - the operation.
     */
    async operate(personId, label, run) {
        const robot = this.deps.robot();
        if (robot === undefined) {
            await this.merge(personId, { notice: REASONS.noRobot });
            return;
        }
        try {
            await this.merge(personId, { ...await run(robot), notice: undefined });
        }
        catch (error) {
            this.deps.warn(`WeChat ${label} for ${personId} failed: ${String(error)}`);
            await this.merge(personId, { notice: reasonWith(REASONS.failed, error) });
        }
    }
    /** Restart a binding's connection now. */
    reconnect(personId) {
        return this.operate(personId, 'reconnect', async (robot) => connection(await robot.reconnect(personId)));
    }
    /** Check a binding's connection and store the outcome. */
    diagnose(personId) {
        return this.operate(personId, 'diagnosis', async (robot) => {
            const result = await robot.diagnose(personId);
            return { diagnosis: { ok: result.ok, checks: result.checks.map(check => ({ ...check })), at: this.now() } };
        });
    }
    /** Change a binding's send mode or command handling. */
    setOptions(personId, options) {
        return this.operate(personId, 'option change', async (robot) => ({ ...connection(robot.setBindingOptions(personId, options)), ...options }));
    }
    /** Abort a running login for one person. */
    stopLogin(personId) {
        this.logins.get(personId)?.abort();
        this.logins.delete(personId);
    }
    /** Run a QR login and bind the person's conversation when it succeeds. */
    async bind(personId) {
        this.stopLogin(personId);
        const robot = this.deps.robot();
        if (robot === undefined) {
            await this.deps.writeState(personId, { status: 'failed', reason: REASONS.noRobot, updatedAt: this.now() });
            return;
        }
        const controller = new AbortController();
        this.logins.set(personId, controller);
        try {
            for await (const state of robot.login(personId, 'wechat', controller.signal)) {
                if (controller.signal.aborted)
                    return;
                if (state.status === 'bound') {
                    const sessionId = this.deps.people().find(person => person.id === personId)?.sessionId;
                    if (sessionId === undefined) {
                        await robot.unbind(personId);
                        await this.deps.writeState(personId, { status: 'failed', reason: REASONS.noSession, updatedAt: this.now() });
                        return;
                    }
                    await robot.bind(personId, { sessionId });
                    await this.deps.writeState(personId, stored(state, this.now()));
                    this.deps.bound?.(personId, sessionId);
                    continue;
                }
                await this.deps.writeState(personId, stored(state, this.now()));
            }
        }
        catch (error) {
            if (controller.signal.aborted)
                return;
            this.deps.warn(`WeChat binding for ${personId} failed: ${String(error)}`);
            await this.deps.writeState(personId, { status: 'failed', reason: reasonWith(REASONS.unknown, error), updatedAt: this.now() });
        }
        finally {
            if (this.logins.get(personId) === controller)
                this.logins.delete(personId);
        }
    }
    /** Remove a person's binding. */
    async unbind(personId) {
        this.stopLogin(personId);
        const robot = this.deps.robot();
        try {
            await robot?.unbind(personId);
        }
        catch (error) {
            this.deps.warn(`WeChat unbinding for ${personId} failed: ${String(error)}`);
        }
        await this.deps.writeState(personId, { status: 'unbound', updatedAt: this.now() });
    }
    /** Forget a removed person entirely: binding, credentials, and stored state. */
    async forget(personId, strict = false) {
        this.stopLogin(personId);
        try {
            await this.deps.robot()?.unbind(personId);
        }
        catch (error) {
            if (strict)
                throw error;
            this.deps.warn(`WeChat unbinding for ${personId} failed: ${String(error)}`);
        }
        await this.deps.writeState(personId, null);
    }
    /** Abort every running login. */
    dispose() {
        for (const controller of this.logins.values())
            controller.abort();
        this.logins.clear();
    }
}
