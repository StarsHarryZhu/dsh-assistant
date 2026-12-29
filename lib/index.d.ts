/**
 * dsh-assisstant settings row (top level, so the settings page can edit it).
 *
 * Owns every setting and the assistant list, and provides the `dshAssisstant`
 * service the preset's plugins read. It also:
 *
 * - hides the `dsh-assisstant` preset from every preset list;
 * - creates each new user's conversation (a session on the hidden
 *   preset in their folder) and writes it back into the assistant list;
 * - runs the assistant's own copies of complete-subagent and im-robot for as long
 *   as their rows are on, tells the first which models workers may run, and keeps
 *   both apart from installed ones;
 * - titles each assistant conversation with its assistant's name;
 * - polls the RMB balance of the DeepSeek account;
 * - carries out the task board's requests (ignore, restore, delete) on `tasks.json`;
 * - runs the page's WeChat requests against its im-robot and stores each binding
 *   state for the page to draw;
 * - runs each assistant's heartbeat, and removes the automation tasks earlier
 *   versions left in the host;
 * - writes down which turns are running, and tells each assistant at the next start
 *   of the app what was cut off.
 * @module dsh-assisstant
 */
import type { Context, Volatile } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { WorkerModel } from './shared/settings.ts';
import type { SharedSettings } from './host/service.ts';
export type { AssistantService, SharedSettings, InputChannel } from './host/service.ts';
export declare const name = "dsh-assisstant";
export declare const inject: string[];
export interface Config {
    compactRatio: Volatile<number>;
    workerModels: Volatile<WorkerModel[]>;
    balanceThreshold: Volatile<number>;
    balanceCheckMinutes: Volatile<number>;
    balanceReminder: Volatile<string>;
    personaSelfCorrect: Volatile<boolean>;
    personaCooldownHours: Volatile<number>;
    personaMaxChars: Volatile<number>;
    profileMaxChars: Volatile<number>;
    offPeakWork: Volatile<boolean>;
    people: Volatile<unknown[]>;
    folderConflicts: Volatile<Record<string, string>>;
    wechatRequest: Volatile<unknown>;
    wechatState: Volatile<Record<string, unknown>>;
    removalRequest: Volatile<unknown>;
    removalResult: Volatile<unknown>;
    boardRequest: Volatile<unknown>;
    archiveRequest: Volatile<unknown>;
    archiveResult: Volatile<unknown>;
}
export declare const Config: z<Config>;
/** Read pre-migration profiles on both first load and subsequent profile changes. */
export declare function readSettings(config: Partial<Config> | undefined): SharedSettings;
/** @returns this plugin's data folder under the DSH home. */
export declare function dataDirectory(): string;
/**
 * Wire the settings row.
 * @param ctx - the plugin context.
 * @param config - the loaded config.
 */
export declare function apply(ctx: Context, config: Config): void;
