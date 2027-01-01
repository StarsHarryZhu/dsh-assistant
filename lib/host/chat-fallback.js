/** Switch to the backup model on API or unclassified stream failures, excluding internal Harness failures and explicit user cancellation. */
import { assistantSettings, readChatModel } from "../shared/settings.js";
const NON_FALLBACK_CODES = new Set([
    'ABORTED',
    'ACCOUNT_SIGN_IN_REQUIRED',
    'CLIENT_UPGRADE_REQUIRED',
    'DISCOVERY_FAILED',
    'DISCOVERY_UNSUPPORTED',
    'DUPLICATE_ADAPTER',
    'DUPLICATE_DIRECTORY',
    'DUPLICATE_DISCOVERY',
    'IMAGE_OFFLOAD_REQUIRED',
    'INVALID_ADAPTER',
    'INVALID_CATALOG',
    'INVALID_CONFIG',
    'INVALID_CREDENTIAL',
    'INVALID_DIRECTORY',
    'INVALID_DISCOVERY',
    'INVALID_MODEL_CONTEXT',
    'INVALID_MODEL_INFO',
    'INVALID_MODEL_MAX_TOKENS',
    'INVALID_MODEL_REASONING',
    'INVALID_PREPARED_CALL',
    'INVALID_REPLAY_STATE',
    'MISSING_CREDENTIAL',
    'MODEL_SWITCH_COMPACTION_FAILED',
    'MODEL_UNSUPPORTED',
    'NO_ADAPTER',
    'NO_CREDENTIAL_STORE',
    'NO_DISCOVERY',
    'REGISTRATION_DISPOSED',
    'REQUEST_EXTENSION',
    'REQUEST_HEADERS',
    'UNKNOWN_MODEL',
    'UNSTORABLE_PROVIDER_ID',
    'UNSUPPORTED_CONTENT',
    'UNSUPPORTED_OPTION',
    'UNSUPPORTED_REASONING_EFFORT',
]);
/**
 * Fall back to the backup model on all API errors and whenever uncertain.
 * Exclude only internal Harness failures and explicit user cancellation.
 */
export function shouldFallback(failure) {
    return !NON_FALLBACK_CODES.has(failure.code ?? '');
}
function sameRoute(a, b) {
    return a.provider === b.provider && a.model === b.model;
}
/**
 * DSH fixes the model before a step and reuses one abort signal for all steps in a turn.
 * Re-dispatch the frozen request through llm.stream so DSH resolves the new adapter and
 * its defaults. Do not resubmit the user input or re-run any tools.
 */
export class ChatFallback {
    deps;
    turns = new WeakMap();
    secondary = new WeakSet();
    terminalFailures = new WeakMap();
    stopsRetry(signal, sessionId) {
        if (!signal || !sessionId)
            return false;
        return this.terminalFailures.get(signal)?.sessionId === sessionId;
    }
    constructor(deps) {
        this.deps = deps;
    }
    handle(request, next) {
        const { sessionId, signal } = request;
        if (!sessionId || request.purpose || this.secondary.has(request) || signal?.aborted)
            return next();
        const recorded = signal ? this.terminalFailures.get(signal) : undefined;
        if (sessionId && recorded && recorded.sessionId === sessionId) {
            const chunk = recorded.chunk;
            return (async function* () {
                yield chunk;
            })();
        }
        const person = this.deps.person(sessionId);
        if (!person?.settings?.fallbackEnabled)
            return next();
        const previous = signal && this.turns.get(signal);
        if (previous?.session === sessionId && sameRoute(previous.primary, request)) {
            return this.resend(request, previous.backup);
        }
        return this.watch(request, sessionId, person.id, next());
    }
    async *watch(request, session, owner, stream) {
        let started = false;
        let fallback;
        for await (const chunk of stream) {
            const failure = chunk.type === 'finish' && chunk.reason?.kind === 'error' ? chunk.reason.failure : undefined;
            if (!started && failure && shouldFallback(failure) && !request.signal?.aborted) {
                const person = this.deps.person(session);
                if (person?.id === owner && person.settings?.fallbackEnabled) {
                    let backup;
                    try {
                        backup = assistantSettings(person).fallbackModel ?? readChatModel(this.deps.primary());
                    }
                    catch (error) {
                        this.deps.warn('Cannot read the DSH primary model: ' + String(error));
                    }
                    if (backup && !sameRoute(request, backup)) {
                        fallback = { backup, failure, chunk };
                        break;
                    }
                }
            }
            // Never mix streamed output, tool arguments, or usage from two adapters.
            started = true;
            yield chunk;
        }
        if (!fallback)
            return;
        if (request.signal?.aborted) {
            yield fallback.chunk;
            return;
        }
        const { backup, failure } = fallback;
        const primary = { provider: request.provider, model: request.model };
        if (request.signal)
            this.turns.set(request.signal, { session, primary, backup });
        this.deps.warn('Chat fallback from ' + request.provider + '/' + request.model + ' to ' + backup.provider + '/' + backup.model + ': ' + (failure.message ?? failure.code));
        yield* this.resend(request, backup, failure);
    }
    async *resend(request, backup, original) {
        request.signal?.throwIfAborted();
        const { reasoningEffort: _effort, maxTokens: _limit, ...rest } = request;
        const retry = Object.freeze({ ...rest, ...backup });
        this.secondary.add(retry);
        for await (const chunk of this.deps.stream(retry)) {
            request.signal?.throwIfAborted();
            if (chunk.type !== 'finish') {
                yield chunk;
                continue;
            }
            // The host's original header still names the composer selection. Its adapter
            // must never receive a replay cursor minted by the backup provider.
            const { replayState: _cursor, ...cleaned } = chunk;
            let terminal = cleaned;
            if (cleaned.reason?.kind === 'error' && cleaned.reason.failure && original) {
                terminal = {
                    ...cleaned,
                    reason: {
                        ...cleaned.reason,
                        failure: {
                            ...cleaned.reason.failure,
                            message: [
                                `主模型: ${original.message?.trim() || original.code?.trim() || '未知错误'}`,
                                `备选模型: ${cleaned.reason.failure.message?.trim() || cleaned.reason.failure.code?.trim() || '未知错误'}`,
                            ].join('\n'),
                        },
                    },
                };
            }
            if (terminal.reason?.kind === 'error' && request.signal && request.sessionId) {
                this.terminalFailures.set(request.signal, { sessionId: request.sessionId, chunk: terminal });
            }
            yield terminal;
        }
    }
}
