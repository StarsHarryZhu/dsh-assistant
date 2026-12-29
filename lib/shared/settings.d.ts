/**
 * Identities, defaults, and the data shapes both halves read from the settings
 * row: the assistant list, WeChat binding requests, and WeChat binding states.
 * The settings row is also the channel between the halves (the page writes a
 * request, the host writes the outcome back), so every reader here accepts
 * anything and keeps only well-formed entries.
 * @module dsh-assisstant/shared/settings
 */
/** The npm package name: the browser bundle's registration id and the Plugins page key for this bundle. */
export declare const PACKAGE_NAME = "@starsharryzhu/dsh-assistant";
/**
 * This plugin's internal id: the settings namespace (the profile row's id),
 * the browser half's locale key, and its data folder. It keeps the package's
 * original spelling so settings, presets, and data written by earlier local
 * installs stay where they are after the package was renamed.
 */
export declare const PLUGIN_ID = "dsh-assisstant";
/** The hidden assistant preset: each user's own conversation. */
export declare const PRESET_ID = "dsh-assisstant";
/** The hidden worker preset every `delegate` child of an assistant conversation runs on. */
export declare const WORKER_PRESET_ID = "dsh-assisstant-worker";
/** The left-sidebar row and main panel id. */
export declare const PANEL_ID = "dsh-assisstant";
/** Defaults for preferences earlier versions stored at the top level. */
export declare const DEFAULTS: {
    readonly compactRatio: 0.5;
    readonly balanceThreshold: 10;
    readonly balanceCheckMinutes: 120;
    readonly balanceReminder: "温馨提示：账户余额只剩 {balance} 元了（低于 {threshold} 元）。";
    readonly personaSelfCorrect: true;
    readonly personaCooldownHours: 24;
    readonly personaMaxChars: 2000;
    readonly profileMaxChars: 6000;
    readonly offPeakWork: true;
};
/** One model workers may run. */
export interface WorkerModel {
    readonly provider: string;
    readonly model: string;
}
/** A provider route for assistant conversation failover. An omitted effort uses that model's default. */
export interface ChatModel extends WorkerModel {
    readonly reasoningEffort?: string;
}
/** The models workers may run until the user chooses others. */
export declare const DEFAULT_WORKER_MODELS: readonly WorkerModel[];
/** What an assistant's workers may change, in the host's sandbox modes. */
export declare const SANDBOX_MODES: readonly ["read-only", "workspace-write", "danger-full-access"];
/** One of `SANDBOX_MODES`. */
export type SandboxMode = typeof SANDBOX_MODES[number];
/**
 * How much of the host's standard workspaces (the folders registered for its
 * ordinary conversations) an assistant takes over: none, the ones ticked in its
 * settings tab, or every one, those registered later included.
 */
export declare const TAKEOVER_MODES: readonly ["none", "some", "all"];
/** One of `TAKEOVER_MODES`. */
export type TakeoverMode = typeof TAKEOVER_MODES[number];
/** The most standard workspaces an assistant keeps ticked. */
export declare const MAX_TAKEOVER_PATHS = 500;
/** Factory settings for a new assistant. */
export declare const ASSISTANT_DEFAULTS: {
    readonly workerModels: readonly WorkerModel[];
    readonly fallbackEnabled: false;
    readonly reminderLeadMinutes: 30;
    readonly dailyBriefTime: "08:00";
    readonly heartbeatMinutes: 60;
    readonly heartbeatIdleWake: true;
    readonly quietStart: "22:00";
    readonly quietEnd: "08:00";
    readonly watchdogStallMinutes: 10;
    readonly completedTaskDays: 90;
    readonly wechatEnabled: true;
    readonly wechatReplyMaxChars: 100;
    readonly wechatMediaDays: 30;
    readonly persona: "assistant";
    readonly takeover: "none";
    readonly compactRatio: 0.5;
    readonly balanceThreshold: 10;
    readonly balanceCheckMinutes: 120;
    readonly balanceReminder: "温馨提示：账户余额只剩 {balance} 元了（低于 {threshold} 元）。";
    readonly personaSelfCorrect: true;
    readonly personaCooldownHours: 24;
    readonly personaMaxChars: 2000;
    readonly profileMaxChars: 6000;
    readonly offPeakWork: true;
};
export interface ModelPreferences {
    readonly compactRatio: number;
    /** The models a worker may run; the assistant conversation picks one per task. */
    readonly workerModels: readonly WorkerModel[];
    readonly balanceThreshold: number;
    readonly balanceCheckMinutes: number;
    readonly balanceReminder: string;
    readonly personaSelfCorrect: boolean;
    readonly personaCooldownHours: number;
    readonly personaMaxChars: number;
    readonly profileMaxChars: number;
    /** Whether work that can wait waits for DeepSeek's off-peak hours. */
    readonly offPeakWork: boolean;
}
/** The settings each assistant has for itself. */
export interface AssistantSettings extends ModelPreferences {
    /** One opt-in fallback for this conversation. Without a pin, follow DSH's live primary selection. */
    readonly fallbackEnabled: boolean;
    readonly fallbackModel?: ChatModel;
    readonly reminderLeadMinutes: number;
    /** `HH:MM` local time of the daily brief, or an empty string when it is off. */
    readonly dailyBriefTime: string;
    /** Minutes between heartbeats; 0 turns them off, and with them the wake-ups that have no other reason. */
    readonly heartbeatMinutes: number;
    /** Whether a heartbeat with nothing due still reaches the model. */
    readonly heartbeatIdleWake: boolean;
    /** `HH:MM` local start of the daily quiet hours; empty, like an end equal to it, means none. */
    readonly quietStart: string;
    /** `HH:MM` local end of the daily quiet hours. */
    readonly quietEnd: string;
    /** Start of the temporary quiet hours, epoch milliseconds. */
    readonly tempQuietFrom?: number;
    /** End of the temporary quiet hours, epoch milliseconds. */
    readonly tempQuietUntil?: number;
    readonly watchdogStallMinutes: number;
    /** Days a task stays in Done after completion or dismissal. Zero disables automatic deletion. */
    readonly completedTaskDays: number;
    readonly wechatEnabled: boolean;
    readonly wechatReplyMaxChars: number;
    /** Days the files sent from WeChat stay in the inbox `.assistant/IM/WeChat/`; 0 keeps them for good. */
    readonly wechatMediaDays: number;
    /** The tone the assistant talks in: a persona id (`personas.ts`). */
    readonly persona: string;
    /** Which standard workspaces the assistant's workers may work in besides its own folder. */
    readonly takeover: TakeoverMode;
    /** The standard workspaces ticked for `takeover: 'some'`, by their folder; absent when none is. */
    readonly takeoverPaths?: readonly string[];
}
/** The shortest WeChat message the settings allow (im-robot's own minimum). */
export declare const MIN_WECHAT_REPLY_CHARS = 10;
/** The longest time WeChat files may be kept other than for good (0): ten years. */
export declare const MAX_WECHAT_MEDIA_DAYS = 3650;
/** The shortest heartbeat interval other than 0 (off), in minutes. */
export declare const MIN_HEARTBEAT_MINUTES = 5;
/** The longest heartbeat interval: a day. */
export declare const MAX_HEARTBEAT_MINUTES = 1440;
/** The shortest stall the watchdog acts on, in minutes. */
export declare const MIN_WATCHDOG_MINUTES = 2;
/** Bounds of the compaction ratio setting. */
export declare const COMPACT_RATIO_RANGE: {
    readonly min: 0.3;
    readonly max: 0.85;
};
/** The longest balance check interval: a week, well below what a timer can hold. */
export declare const MAX_BALANCE_CHECK_MINUTES = 10080;
/**
 * One assistant: the user it serves sets it up on the page with a
 * name, what it should call them, and a workspace folder holding its one
 * conversation.
 */
export interface Person {
    /** Stable id chosen by the page; also the WeChat binding id. */
    readonly id: string;
    /** The assistant's name, shown on its tab. */
    readonly name: string;
    /** What the assistant calls its user; absent when they left it empty. */
    readonly address?: string;
    /** Absolute workspace folder, chosen when the assistant is created. */
    readonly cwd?: string;
    /** Where the user said they are, in their words, when the assistant was created; the assistant works out the time zone from it. */
    readonly zoneHint?: string;
    /** The person's conversation; the host creates it and writes it back. */
    readonly sessionId?: string;
    /** Old profiles can still contain top-level preferences. Never inherit them twice. */
    readonly individualSettings?: true;
    /** What this assistant changed from `ASSISTANT_DEFAULTS`. */
    readonly settings?: Partial<AssistantSettings>;
}
/** How a binding hands a message to a conversation that is still working: wait in line, or join the running turn. */
export type WechatSendMode = 'queue' | 'steer';
/** The per-binding options the IM tab edits. */
export interface WechatOptions {
    readonly sendMode?: WechatSendMode;
    /** Whether a WeChat message starting with `/` runs as a command. */
    readonly commands?: boolean;
}
/** What the page can ask the host to do with one person's WeChat. */
export declare const WECHAT_ACTIONS: readonly ["bind", "unbind", "cancel", "reconnect", "diagnose", "options"];
/** A WeChat request the page writes; a new nonce makes the host act again. */
export interface WechatRequest {
    readonly personId: string;
    readonly action: (typeof WECHAT_ACTIONS)[number];
    readonly nonce: string;
    /** The options to apply, with `action: 'options'`. */
    readonly options?: WechatOptions;
}
/** What the task board can ask the host to do with a task. */
export declare const BOARD_ACTIONS: readonly ["ignore", "archive", "unarchive", "delete"];
/** A task board request the page writes; a new nonce makes the host act again. */
export interface BoardRequest {
    readonly personId: string;
    readonly action: (typeof BOARD_ACTIONS)[number];
    /** The task's id in `tasks.json`. */
    readonly taskId: string;
    readonly nonce: string;
}
/** One step of a connection diagnosis, in plain Chinese. */
export interface WechatCheck {
    readonly label: string;
    readonly ok: boolean;
    readonly detail?: string;
}
/** One person's WeChat binding as the host reports it. */
export interface WechatState {
    readonly status: 'qr' | 'scanned' | 'bound' | 'expired' | 'failed' | 'unbound';
    /** Text to encode as the QR code, while `status` is `qr`. */
    readonly qr?: string;
    /** When the QR code stops working, epoch milliseconds. */
    readonly expiresAt?: number;
    /** Stable over connection updates. A new binding must never receive retries from a previous account. */
    readonly boundAt?: number;
    /** Masked WeChat user id once bound. */
    readonly user?: string;
    /** Plain-language reason for `expired` or `failed`. */
    readonly reason?: string;
    /** While bound: whether messages are being received. */
    readonly connected?: boolean;
    /** While bound: the latest unresolved problem, in plain Chinese. */
    readonly lastError?: string;
    readonly sendMode?: WechatSendMode;
    readonly commands?: boolean;
    /** The latest diagnosis. */
    readonly diagnosis?: {
        readonly ok: boolean;
        readonly checks: readonly WechatCheck[];
        readonly at: number;
    };
    /** Why the latest reconnect, diagnosis, or option change could not run. */
    readonly notice?: string;
    /** When the host wrote this state, epoch milliseconds. */
    readonly updatedAt: number;
}
/** Reject incomplete routes instead of silently sending a conversation to a different provider. */
export declare function readChatModel(value: unknown): ChatModel | undefined;
/** One validation path for assistant settings and older profile values. */
export declare function preferences(record: Record<string, unknown>): Partial<ModelPreferences>;
/** Store only deviations from factory settings, including ordered model choices. */
export declare function storedSettings(settings: Record<string, unknown>): Record<string, unknown>;
/** Copy old top-level preferences into each existing assistant just once. */
export declare function legacyPreferences(value?: Record<string, unknown> | ModelPreferences): Partial<ModelPreferences> | undefined;
/**
 * Read the assistant list.
 * @param value - the stored `people` value.
 * @param legacy - older top-level model, cost and persona preferences.
 * @returns well-formed people in stored order, first entry winning on a duplicate id.
 */
export declare function readPeople(value: unknown, legacy?: Record<string, unknown> | ModelPreferences): Person[];
/**
 * Read an assistant's stored settings.
 * @param value - the stored `settings` of one assistant list entry.
 * @returns the well-formed fields, or undefined when none is.
 */
export declare function readAssistantSettings(value: unknown): Partial<AssistantSettings> | undefined;
/**
 * One assistant's settings with defaults for what it never changed.
 * @param person - the assistant; undefined gives the defaults.
 * @returns every field.
 */
export declare function assistantSettings(person: Pick<Person, 'settings'> | undefined): AssistantSettings;
/**
 * Read the models workers may run.
 * @param value - the stored `workerModels` value.
 * @returns the well-formed models without repeats; the defaults when none is left, since a worker must run something.
 */
export declare function readWorkerModels(value: unknown): WorkerModel[];
/**
 * Read the pending WeChat request.
 * @param value - the stored `wechatRequest` value.
 * @returns the request, or undefined when there is none or it is malformed.
 */
export declare function readWechatRequest(value: unknown): WechatRequest | undefined;
/**
 * Read the pending task board request.
 * @param value - the stored `boardRequest` value.
 * @returns the request, or undefined when there is none or it is malformed.
 */
export declare function readBoardRequest(value: unknown): BoardRequest | undefined;
/** @returns the well-formed options, or undefined when none is. */
export declare function readWechatOptions(value: unknown): WechatOptions | undefined;
/**
 * Read every person's WeChat state.
 * @param value - the stored `wechatState` value.
 * @returns person id → well-formed state.
 */
export declare function readWechatStates(value: unknown): Record<string, WechatState>;
/**
 * A folder name for a person: their name with characters no file system
 * accepts replaced by "-".
 * @param name - the person's name.
 * @returns a single path segment, never empty and never "." or "..".
 */
export declare function folderName(name: string): string;
/** A deletion is tied to the confirmed conversation. The page never supplies a filesystem path. */
export interface RemovalRequest {
    readonly personId: string;
    readonly sessionId: string;
    readonly nonce: string;
}
export declare function readRemovalRequest(value: unknown): RemovalRequest | undefined;
