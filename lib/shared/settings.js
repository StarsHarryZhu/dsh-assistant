/**
 * Identities, defaults, and the data shapes both halves read from the settings
 * row: the assistant list, WeChat binding requests, and WeChat binding states.
 * The settings row is also the channel between the halves (the page writes a
 * request, the host writes the outcome back), so every reader here accepts
 * anything and keeps only well-formed entries.
 * @module dsh-assisstant/shared/settings
 */
import { DEFAULT_PERSONA, PERSONAS } from "./personas.js";
/** The npm package name: the browser bundle's registration id and the Plugins page key for this bundle. */
export const PACKAGE_NAME = '@starsharryzhu/dsh-assistant';
/**
 * This plugin's internal id: the settings namespace (the profile row's id),
 * the browser half's locale key, and its data folder. It keeps the package's
 * original spelling so settings, presets, and data written by earlier local
 * installs stay where they are after the package was renamed.
 */
export const PLUGIN_ID = 'dsh-assisstant';
/** The hidden assistant preset: each user's own conversation. */
export const PRESET_ID = 'dsh-assisstant';
/** The hidden worker preset every `delegate` child of an assistant conversation runs on. */
export const WORKER_PRESET_ID = 'dsh-assisstant-worker';
/** The left-sidebar row and main panel id. */
export const PANEL_ID = 'dsh-assisstant';
/** Defaults for preferences earlier versions stored at the top level. */
export const DEFAULTS = {
    compactRatio: 0.5,
    balanceThreshold: 10,
    balanceCheckMinutes: 120,
    balanceReminder: '温馨提示：账户余额只剩 {balance} 元了（低于 {threshold} 元）。',
    personaSelfCorrect: true,
    personaCooldownHours: 24,
    personaMaxChars: 2000,
    profileMaxChars: 6000,
    offPeakWork: true,
};
/** The models workers may run until the user chooses others. */
export const DEFAULT_WORKER_MODELS = [{ provider: 'deepseek-account', model: 'deepseek-flash' }];
/** What an assistant's workers may change, in the host's sandbox modes. */
export const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'];
/**
 * How much of the host's standard workspaces (the folders registered for its
 * ordinary conversations) an assistant takes over: none, the ones ticked in its
 * settings tab, or every one, those registered later included.
 */
export const TAKEOVER_MODES = ['none', 'some', 'all'];
/** The most standard workspaces an assistant keeps ticked. */
export const MAX_TAKEOVER_PATHS = 500;
/** Factory settings for a new assistant. */
export const ASSISTANT_DEFAULTS = {
    ...DEFAULTS,
    workerModels: DEFAULT_WORKER_MODELS,
    fallbackEnabled: false,
    reminderLeadMinutes: 30,
    dailyBriefTime: '08:00',
    heartbeatMinutes: 60,
    heartbeatIdleWake: true,
    quietStart: '22:00',
    quietEnd: '08:00',
    watchdogStallMinutes: 10,
    completedTaskDays: 90,
    wechatEnabled: true,
    wechatReplyMaxChars: 100,
    wechatMediaDays: 30,
    persona: DEFAULT_PERSONA,
    takeover: 'none',
};
/** The shortest WeChat message the settings allow (im-robot's own minimum). */
export const MIN_WECHAT_REPLY_CHARS = 10;
/** The longest time WeChat files may be kept other than for good (0): ten years. */
export const MAX_WECHAT_MEDIA_DAYS = 3650;
/** The shortest heartbeat interval other than 0 (off), in minutes. */
export const MIN_HEARTBEAT_MINUTES = 5;
/** The longest heartbeat interval: a day. */
export const MAX_HEARTBEAT_MINUTES = 1440;
/** The shortest stall the watchdog acts on, in minutes. */
export const MIN_WATCHDOG_MINUTES = 2;
/** Bounds of the compaction ratio setting. */
export const COMPACT_RATIO_RANGE = { min: 0.3, max: 0.85 };
/** The longest balance check interval: a week, well below what a timer can hold. */
export const MAX_BALANCE_CHECK_MINUTES = 10_080;
/** What the page can ask the host to do with one person's WeChat. */
export const WECHAT_ACTIONS = ['bind', 'unbind', 'cancel', 'reconnect', 'diagnose', 'options'];
/** What the task board can ask the host to do with a task. */
export const BOARD_ACTIONS = ['ignore', 'archive', 'unarchive', 'delete'];
/** @returns the value as a non-empty trimmed string, or undefined. */
function text(value) {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}
/** Reject incomplete routes instead of silently sending a conversation to a different provider. */
export function readChatModel(value) {
    if (!value || typeof value !== 'object')
        return;
    const entry = value;
    const provider = text(entry.provider);
    const model = text(entry.model);
    const reasoningEffort = text(entry.reasoningEffort);
    if (!provider || !model || (entry.reasoningEffort !== undefined && !reasoningEffort))
        return;
    return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
}
/** One validation path for assistant settings and older profile values. */
export function preferences(record) {
    const bounded = (value, min, max = Infinity) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
    return {
        ...fieldOf('workerModels', Array.isArray(record.workerModels) ? readWorkerModels(record.workerModels) : undefined),
        ...fieldOf('compactRatio', bounded(record.compactRatio, COMPACT_RATIO_RANGE.min, COMPACT_RATIO_RANGE.max)),
        ...fieldOf('balanceThreshold', bounded(record.balanceThreshold, 0)),
        ...fieldOf('balanceCheckMinutes', bounded(atLeast(record.balanceCheckMinutes, 1), 1, MAX_BALANCE_CHECK_MINUTES)),
        ...fieldOf('balanceReminder', text(record.balanceReminder) === undefined ? undefined : record.balanceReminder),
        ...fieldOf('personaSelfCorrect', typeof record.personaSelfCorrect === 'boolean' ? record.personaSelfCorrect : undefined),
        ...fieldOf('personaCooldownHours', atLeast(record.personaCooldownHours, 0)),
        ...fieldOf('personaMaxChars', atLeast(record.personaMaxChars, 200)),
        ...fieldOf('profileMaxChars', atLeast(record.profileMaxChars, 500)),
        ...fieldOf('offPeakWork', typeof record.offPeakWork === 'boolean' ? record.offPeakWork : undefined),
    };
}
/** Store only deviations from factory settings, including ordered model choices. */
export function storedSettings(settings) {
    return Object.fromEntries(Object.entries(settings).filter(([key, value]) => {
        const fallback = ASSISTANT_DEFAULTS[key];
        return value !== undefined && (Array.isArray(value) ? JSON.stringify(value) !== JSON.stringify(fallback) : value !== fallback);
    }));
}
/** Copy old top-level preferences into each existing assistant just once. */
export function legacyPreferences(value) {
    if (value === undefined)
        return undefined;
    const kept = storedSettings(preferences({ ...value }));
    return Object.keys(kept).length === 0 ? undefined : kept;
}
/**
 * Read the assistant list.
 * @param value - the stored `people` value.
 * @param legacy - older top-level model, cost and persona preferences.
 * @returns well-formed people in stored order, first entry winning on a duplicate id.
 */
export function readPeople(value, legacy) {
    const inherited = legacyPreferences(legacy);
    if (!Array.isArray(value))
        return [];
    const seen = new Set();
    const people = [];
    for (const entry of value) {
        if (entry === null || typeof entry !== 'object')
            continue;
        const record = entry;
        const id = text(record.id);
        const name = text(record.name);
        if (id === undefined || name === undefined || seen.has(id))
            continue;
        seen.add(id);
        const address = text(record.address);
        const cwd = text(record.cwd);
        const sessionId = text(record.sessionId);
        const zoneHint = text(record.zoneHint);
        const migrate = inherited !== undefined && record.individualSettings !== true;
        const settings = readAssistantSettings(migrate ? { ...inherited, ...record.settings } : record.settings);
        people.push({
            id,
            name,
            ...(address === undefined ? {} : { address }),
            ...(cwd === undefined ? {} : { cwd }),
            ...(zoneHint === undefined ? {} : { zoneHint }),
            ...(sessionId === undefined ? {} : { sessionId }),
            ...(migrate || record.individualSettings === true ? { individualSettings: true } : {}),
            ...(settings === undefined ? {} : { settings }),
        });
    }
    return people;
}
/** @returns the integer when it is at least `min`, else undefined. */
function atLeast(value, min) {
    return typeof value === 'number' && Number.isInteger(value) && value >= min ? value : undefined;
}
/** @returns a usable heartbeat interval: 0, or within the bounds. */
function heartbeatInterval(value) {
    if (!Number.isInteger(value))
        return undefined;
    const minutes = value;
    return minutes === 0 || (minutes >= MIN_HEARTBEAT_MINUTES && minutes <= MAX_HEARTBEAT_MINUTES) ? minutes : undefined;
}
/** @returns a usable number of days to keep WeChat files: 0, or within the bound. */
function mediaDays(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_WECHAT_MEDIA_DAYS ? value : undefined;
}
/** @returns the absolute folders, without repeats, or undefined when none is left. */
function folders(value) {
    if (!Array.isArray(value))
        return undefined;
    const paths = [];
    for (const entry of value) {
        const path = text(entry);
        if (path === undefined || !(path.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(path)) || paths.includes(path))
            continue;
        paths.push(path);
        if (paths.length === MAX_TAKEOVER_PATHS)
            break;
    }
    return paths.length === 0 ? undefined : paths;
}
/** @returns a usable instant, epoch milliseconds. */
function instant(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
/**
 * Read an assistant's stored settings.
 * @param value - the stored `settings` of one assistant list entry.
 * @returns the well-formed fields, or undefined when none is.
 */
export function readAssistantSettings(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    const fallbackModel = readChatModel(record.fallbackModel);
    const fields = {
        ...preferences(record),
        ...fieldOf('fallbackEnabled', typeof record.fallbackEnabled === 'boolean' && (record.fallbackModel === undefined || fallbackModel)
            ? record.fallbackEnabled : undefined),
        ...fieldOf('fallbackModel', fallbackModel),
        ...fieldOf('reminderLeadMinutes', atLeast(record.reminderLeadMinutes, 0)),
        ...fieldOf('dailyBriefTime', typeof record.dailyBriefTime === 'string' ? record.dailyBriefTime.trim() : undefined),
        ...fieldOf('heartbeatMinutes', heartbeatInterval(record.heartbeatMinutes)),
        ...fieldOf('heartbeatIdleWake', typeof record.heartbeatIdleWake === 'boolean' ? record.heartbeatIdleWake : undefined),
        ...fieldOf('quietStart', typeof record.quietStart === 'string' ? record.quietStart.trim() : undefined),
        ...fieldOf('quietEnd', typeof record.quietEnd === 'string' ? record.quietEnd.trim() : undefined),
        ...fieldOf('tempQuietFrom', instant(record.tempQuietFrom)),
        ...fieldOf('tempQuietUntil', instant(record.tempQuietUntil)),
        ...fieldOf('watchdogStallMinutes', atLeast(record.watchdogStallMinutes, MIN_WATCHDOG_MINUTES)),
        ...fieldOf('completedTaskDays', atLeast(record.completedTaskDays, 0)),
        ...fieldOf('wechatEnabled', typeof record.wechatEnabled === 'boolean' ? record.wechatEnabled : undefined),
        ...fieldOf('wechatReplyMaxChars', atLeast(record.wechatReplyMaxChars, MIN_WECHAT_REPLY_CHARS)),
        ...fieldOf('wechatMediaDays', mediaDays(record.wechatMediaDays)),
        ...fieldOf('persona', PERSONAS.some(persona => persona.id === record.persona) ? record.persona : undefined),
        ...fieldOf('takeover', TAKEOVER_MODES.includes(record.takeover) ? record.takeover : undefined),
        ...fieldOf('takeoverPaths', folders(record.takeoverPaths)),
    };
    return Object.keys(fields).length === 0 ? undefined : fields;
}
/** @returns the one-field object, or an empty one when the value is missing. */
function fieldOf(key, value) {
    return value === undefined ? {} : { [key]: value };
}
/**
 * One assistant's settings with defaults for what it never changed.
 * @param person - the assistant; undefined gives the defaults.
 * @returns every field.
 */
export function assistantSettings(person) {
    return { ...ASSISTANT_DEFAULTS, ...person?.settings };
}
/**
 * Read the models workers may run.
 * @param value - the stored `workerModels` value.
 * @returns the well-formed models without repeats; the defaults when none is left, since a worker must run something.
 */
export function readWorkerModels(value) {
    const seen = new Set();
    const models = [];
    for (const entry of Array.isArray(value) ? value : []) {
        if (entry === null || typeof entry !== 'object')
            continue;
        const provider = text(entry.provider);
        const model = text(entry.model);
        if (provider === undefined || model === undefined || seen.has(`${provider}/${model}`))
            continue;
        seen.add(`${provider}/${model}`);
        models.push({ provider, model });
    }
    return models.length === 0 ? [...DEFAULT_WORKER_MODELS] : models;
}
/**
 * Read the pending WeChat request.
 * @param value - the stored `wechatRequest` value.
 * @returns the request, or undefined when there is none or it is malformed.
 */
export function readWechatRequest(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    const personId = text(record.personId);
    const nonce = text(record.nonce);
    const action = record.action;
    if (personId === undefined || nonce === undefined)
        return undefined;
    if (!WECHAT_ACTIONS.includes(action))
        return undefined;
    const options = readWechatOptions(record.options);
    return { personId, action: action, nonce, ...(options === undefined ? {} : { options }) };
}
/**
 * Read the pending task board request.
 * @param value - the stored `boardRequest` value.
 * @returns the request, or undefined when there is none or it is malformed.
 */
export function readBoardRequest(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    const personId = text(record.personId);
    const taskId = text(record.taskId);
    const nonce = text(record.nonce);
    if (personId === undefined || taskId === undefined || nonce === undefined)
        return undefined;
    if (!BOARD_ACTIONS.includes(record.action))
        return undefined;
    return { personId, action: record.action, taskId, nonce };
}
/** @returns the well-formed options, or undefined when none is. */
export function readWechatOptions(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    const sendMode = record.sendMode === 'queue' || record.sendMode === 'steer' ? record.sendMode : undefined;
    const commands = typeof record.commands === 'boolean' ? record.commands : undefined;
    if (sendMode === undefined && commands === undefined)
        return undefined;
    return { ...(sendMode === undefined ? {} : { sendMode }), ...(commands === undefined ? {} : { commands }) };
}
/** @returns the well-formed diagnosis, or undefined. */
function readDiagnosis(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const record = value;
    if (typeof record.ok !== 'boolean' || typeof record.at !== 'number' || !Array.isArray(record.checks))
        return undefined;
    const checks = [];
    for (const entry of record.checks) {
        if (entry === null || typeof entry !== 'object')
            continue;
        const check = entry;
        const label = text(check.label);
        if (label === undefined || typeof check.ok !== 'boolean')
            continue;
        const detail = text(check.detail);
        checks.push({ label, ok: check.ok, ...(detail === undefined ? {} : { detail }) });
    }
    return { ok: record.ok, checks, at: record.at };
}
const STATUSES = new Set(['qr', 'scanned', 'bound', 'expired', 'failed', 'unbound']);
/**
 * Read every person's WeChat state.
 * @param value - the stored `wechatState` value.
 * @returns person id → well-formed state.
 */
export function readWechatStates(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return {};
    const states = {};
    for (const [personId, entry] of Object.entries(value)) {
        if (entry === null || typeof entry !== 'object')
            continue;
        const record = entry;
        const status = record.status;
        if (!STATUSES.has(status))
            continue;
        const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : 0;
        const qr = text(record.qr);
        const user = text(record.user);
        const reason = text(record.reason);
        const expiresAt = typeof record.expiresAt === 'number' ? record.expiresAt : undefined;
        const lastError = text(record.lastError);
        const notice = text(record.notice);
        const options = readWechatOptions(record);
        const diagnosis = readDiagnosis(record.diagnosis);
        states[personId] = {
            status,
            updatedAt,
            ...(status === 'bound' && typeof record.boundAt === 'number' ? { boundAt: record.boundAt } : {}),
            ...(qr === undefined ? {} : { qr }),
            ...(expiresAt === undefined ? {} : { expiresAt }),
            ...(user === undefined ? {} : { user }),
            ...(reason === undefined ? {} : { reason }),
            ...(typeof record.connected === 'boolean' ? { connected: record.connected } : {}),
            ...(lastError === undefined ? {} : { lastError }),
            ...options,
            ...(diagnosis === undefined ? {} : { diagnosis }),
            ...(notice === undefined ? {} : { notice }),
        };
    }
    return states;
}
/**
 * A folder name for a person: their name with characters no file system
 * accepts replaced by "-".
 * @param name - the person's name.
 * @returns a single path segment, never empty and never "." or "..".
 */
export function folderName(name) {
    const cleaned = name.replace(/[/\\:*?"<>|\u0000-\u001F]/gu, '-').trim();
    return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'untitled' : cleaned;
}
export function readRemovalRequest(value) {
    if (!value || typeof value !== 'object')
        return;
    const record = value;
    const personId = text(record.personId);
    const sessionId = text(record.sessionId);
    const nonce = text(record.nonce);
    if (personId && sessionId && nonce && /^[a-z0-9]{12}$/iu.test(nonce))
        return { personId, sessionId, nonce };
}
