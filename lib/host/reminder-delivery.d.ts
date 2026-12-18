import type { DueReminder } from './records/calendar.ts';
/** No message bodies are persisted outside the workspace. */
export interface Receipt {
    app?: boolean;
    chat?: true | 'disabled';
    retryAt: number;
    attemptedAt: number;
    /** Absolute reminders have no event deadline. Repeated failures must not extend their lifetime. */
    expiresAt?: number;
}
export interface Delivery {
    readonly receipts: Record<string, Receipt>;
    checkpoint(): void;
}
interface Channels {
    app(text: string): Promise<void>;
    /** Binding time, zero for an older binding, absent for an explicitly disabled or unbound account. */
    boundAt?: number;
    chat(text: string): void;
    warn(message: string): void;
    now(): number;
}
/** A successful handoff means the host or the bound robot accepted the message. */
export declare function deliverReminders(cwd: string, due: readonly DueReminder[], delivery: Delivery, channels: Channels): Promise<string[]>;
export {};
