/** Switch to the backup model on API or unclassified stream failures, excluding internal Harness failures and explicit user cancellation. */
import { type ChatModel, type Person } from '../shared/settings.ts';
/** The fields used from DSH GenerateOptions and StreamChunk. Preserve the rest verbatim. */
export interface ChatRequest extends ChatModel {
    readonly sessionId?: string;
    readonly purpose?: string;
    readonly signal?: AbortSignal;
    readonly messages: readonly unknown[];
    readonly maxTokens?: number;
}
interface Failure {
    readonly code?: string;
    readonly status?: number;
    readonly message?: string;
}
export interface ChatChunk {
    readonly type: string;
    readonly reason?: {
        readonly kind: string;
        readonly failure?: Failure;
    };
    readonly replayState?: unknown;
}
interface Dependencies {
    person(sessionId: string): Person | undefined;
    primary(): ChatModel | undefined;
    stream(request: ChatRequest): AsyncIterable<ChatChunk>;
    warn(message: string): void;
}
/**
 * Fall back to the backup model on all API errors and whenever uncertain.
 * Exclude only internal Harness failures and explicit user cancellation.
 */
export declare function shouldFallback(failure: Failure): boolean;
/**
 * DSH fixes the model before a step and reuses one abort signal for all steps in a turn.
 * Re-dispatch the frozen request through llm.stream so DSH resolves the new adapter and
 * its defaults. Do not resubmit the user input or re-run any tools.
 */
export declare class ChatFallback {
    private readonly deps;
    private readonly turns;
    private readonly secondary;
    private readonly terminalFailures;
    stopsRetry(signal: AbortSignal | undefined, sessionId: string | undefined): boolean;
    constructor(deps: Dependencies);
    handle(request: ChatRequest, next: () => AsyncIterable<ChatChunk>): AsyncIterable<ChatChunk>;
    private watch;
    private resend;
}
export {};
