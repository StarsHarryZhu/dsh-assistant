/**
 * The names of the assistant conversation's own tools and the plain titles their
 * calls show under: the user reads these in the conversation, never a tool's name. Shared by the
 * host's call presentation and the browser half's conversation row.
 * @module dsh-assisstant/shared/record-tools
 */
/** Each record tool, with its label and the argument that names what it touches. */
declare const TITLES: {
    readonly add_schedule: readonly ["记日程", "title"];
    readonly delete_schedule: readonly ["删日程", "match"];
    readonly add_schedule_reminder: readonly ["设提醒", "schedule"];
    readonly update_schedule_reminder: readonly ["改提醒", undefined];
    readonly delete_schedule_reminder: readonly ["删提醒", undefined];
    readonly list_update: readonly ["改清单", "list"];
    readonly memo_set: readonly ["记备忘", "key"];
    readonly log_add: readonly ["记流水", "log"];
    readonly project_update: readonly ["改项目", "project"];
    readonly recall: readonly ["查记录", undefined];
    readonly profile_set: readonly ["记下你的信息", undefined];
    readonly persona_set: readonly ["调整说话方式", undefined];
    readonly record_delete: readonly ["删除记录", "name"];
    readonly im_route: readonly ["回复也发到微信", undefined];
    readonly wake_after: readonly ["稍后再看", "reason"];
    readonly heartbeat_note: readonly ["安排后面要做的事", "note"];
    readonly wake_cancel: readonly ["取消稍后再看", "match"];
    readonly quiet_set: readonly ["改勿扰时间", undefined];
    readonly brief_set: readonly ["改早上提示时间", "time"];
    readonly media_copy: readonly ["复制微信发来的文件", "file"];
    readonly schedule_image: readonly ["画一周日程", undefined];
    readonly task_set: readonly ["更新任务看板", "title"];
};
/** A record tool's name. */
export type RecordToolName = keyof typeof TITLES;
/** Every record tool. */
export declare const RECORD_TOOLS: RecordToolName[];
/**
 * @param tool - a record tool's name.
 * @param args - its arguments so far; they may be incomplete while it prepares.
 * @returns the plain title: "记日程：看牙医".
 */
export declare function recordToolTitle(tool: RecordToolName, args: Readonly<Record<string, unknown>>): string;
export {};
