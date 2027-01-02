/**
 * dsh-assisstant settings row (top level, so the settings page can edit it).
 *
 * Owns every setting and the assistant list, and provides the `dshAssisstant`
 * service the preset's plugins read. It also:
 *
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
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { preferences, storedSettings, COMPACT_RATIO_RANGE, DEFAULTS, DEFAULT_WORKER_MODELS, PLUGIN_ID, PRESET_ID, WORKER_PRESET_ID, assistantSettings, readBoardRequest, readPeople, readRemovalRequest, readWorkerModels, readWechatRequest, readWechatStates } from "./shared/settings.js";
import { DEFAULT_PEAK_HOURS, parsePeakHours, peakSpanAt } from "./shared/peak.js";
import { ChatFallback } from "./host/chat-fallback.js";
import { queryBalance } from "./host/balance.js";
import { readArchiveRequest } from "./shared/archive.js";
import { exportWorkspace, importWorkspace } from "./host/workspace-zip.js";
import { clearAssistantRecords, removalWorkspace } from "./host/removal.js";
import { BoardRequests } from "./host/board.js";
import { pruneOldFiles, wechatFolder } from "./host/inbox.js";
import { processZone, readProfileZone } from "./shared/time.js";
import { Heartbeat, clearAutomationTasks } from "./host/heartbeat.js";
import { greetingText, introductionText, mergePeople, needingSessions, removedPeople } from "./host/people.js";
import { findDuplicateFiles } from "./host/outbound.js";
import { quietSpanAt } from "./host/quiet.js";
import { ASSISTANT_FOLDER, PROFILE_FILE, TASKS_FILE, TEMP_FOLDER } from "./shared/files.js";
import { TEMP_DAYS } from "./host/week-image.js";
import { deliverReminders } from "./host/reminder-delivery.js";
import { reminderReply, replyStream } from "./host/reminder-reply.js";
import { parseTasks } from "./shared/tasks.js";
import { editTasks, taskLine } from "./host/records/tasks.js";
import { workspaceStore } from "./host/records/store.js";
import { readOptionalText } from "./host/files.js";
import { inboxDownload, temporaryAsset } from "./host/assistant-folder.js";
import { WorkspaceMigration } from "./host/migration.js";
import { pruneRecords, tidyView } from "./host/records/tidy.js";
import { TaskTracker, settledState, watchSettlements } from "./host/task-status.js";
import { ModelResearch, fingerprintOf } from "./host/model-research.js";
import { OwnSubagents, adoptWorkers, claimOwnPresets } from "./host/own-subagents.js";
import { adoptAccounts, startWechat } from "./host/own-wechat.js";
import { SettingsWriter, guarded, noteAgent, outsideTransactions, sendHostNote } from "./host/service.js";
import { TitlePin } from "./host/title.js";
import { AnswerGuard } from "./host/answer-guard.js";
import { folderConflicts, takenOverWorkspaces } from "./host/takeover.js";
import { WechatLink } from "./host/wechat-link.js";
import { WorkLedger, launchId } from "./host/unfinished.js";
import { Watchdog } from "./host/watchdog.js";
export const name = PLUGIN_ID;
export const inject = ['agents'];
export const Config = z.object({
    compactRatio: z.number().min(COMPACT_RATIO_RANGE.min).max(COMPACT_RATIO_RANGE.max).default(DEFAULTS.compactRatio)
        .description('Compact a conversation once its context reaches this share of the window').volatile(),
    workerModels: z.array(z.object({ provider: z.string().required(), model: z.string().required() })).default([...DEFAULT_WORKER_MODELS])
        .description('The models background workers may run; the assistant picks one per task').volatile(),
    balanceThreshold: z.number().min(0).default(DEFAULTS.balanceThreshold)
        .description('Remind about recharging below this many yuan').volatile(),
    balanceCheckMinutes: z.natural().min(1).default(DEFAULTS.balanceCheckMinutes)
        .description('Minutes between balance checks').volatile(),
    balanceReminder: z.string().default(DEFAULTS.balanceReminder)
        .description('Reminder wording; {balance} and {threshold} are filled in').volatile(),
    personaSelfCorrect: z.boolean().default(DEFAULTS.personaSelfCorrect)
        .description('Let the assistant adjust its persona to each user').volatile(),
    personaCooldownHours: z.natural().default(DEFAULTS.personaCooldownHours)
        .description('Hours between two persona changes').volatile(),
    personaMaxChars: z.natural().min(200).default(DEFAULTS.personaMaxChars)
        .description('Longest persona.md the assistant keeps').volatile(),
    profileMaxChars: z.natural().min(500).default(DEFAULTS.profileMaxChars)
        .description('Longest profile.md the assistant keeps').volatile(),
    offPeakWork: z.boolean().default(DEFAULTS.offPeakWork)
        .description('Work that can wait waits for DeepSeek\'s off-peak hours').volatile(),
    folderConflicts: z.dict(z.string()).default({}).description('Overlapping assistant workspace ids (checked by the host)').volatile(),
    people: z.array(z.any()).default([]).description('The assistant list (managed by the assistant page)').volatile(),
    wechatRequest: z.any().description('The assistant page\'s latest WeChat request').volatile(),
    wechatState: z.dict(z.any()).default({}).description('WeChat binding states (written by the host)').volatile(),
    removalRequest: z.any().description('Confirmed assistant removal').volatile(),
    removalResult: z.any().description('Result of removing the assistant').volatile(),
    boardRequest: z.any().description('The task board\'s latest request').volatile(),
    archiveRequest: z.any().description('The assistant page\'s latest ZIP request').volatile(),
    archiveResult: z.any().description('The host\'s latest ZIP result').volatile(),
});
/** How long WeChat's row may be gone before the page says so; starting the app takes less. */
const ROBOT_ABSENT_MS = 15_000;
/** A live config value, or undefined when `apply` was called without the loader. */
function live(value) {
    return value?.get();
}
/** Read pre-migration profiles on both first load and subsequent profile changes. */
export function readSettings(config) {
    const keys = [...Object.keys(DEFAULTS), 'workerModels'];
    const raw = Object.fromEntries(keys.map(key => [key, live(config?.[key])]));
    return { ...DEFAULTS, workerModels: DEFAULT_WORKER_MODELS, ...preferences(raw) };
}
// Published with the plugin. An old user-supplied hours string is deliberately ignored.
const PEAK_WINDOWS = parsePeakHours(DEFAULT_PEAK_HOURS);
/** @returns this plugin's data folder under the DSH home. */
export function dataDirectory() {
    return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugin-data', PLUGIN_ID);
}
/**
 * Wire the settings row.
 * @param ctx - the plugin context.
 * @param config - the loaded config.
 */
export function apply(ctx, config) {
    const host = ctx;
    const warn = (message) => { ctx.logger.warn(message); };
    /** Run work nobody awaits; what it rejects with is logged, never unhandled. */
    const background = (label, work) => { guarded(warn, label, work)(); };
    const storedPeople = () => readPeople(live(config?.people), readSettings(config));
    /** The stored binding states, a fresh copy each time. */
    const wechatStates = () => readWechatStates(live(config?.wechatState));
    const writer = new SettingsWriter(() => host.get('settings'), PLUGIN_ID, warn, run => outsideTransactions(host.get('hmr'))(run));
    let people = storedPeople();
    let removing;
    const activePeople = () => removing === undefined ? people : people.filter(person => person.id !== removing);
    const personForSession = (sessionId) => sessionId === undefined ? undefined : activePeople().find(person => person.sessionId === sessionId);
    const settings = (sessionId) => assistantSettings(personForSession(sessionId));
    const selections = () => people.map(person => {
        const { workerModels, offPeakWork } = assistantSettings(person);
        return { id: person.id, models: workerModels, offPeakWork, ready: person.sessionId !== undefined && person.cwd !== undefined };
    });
    const workerModels = () => people.length === 0 ? [] : readWorkerModels(selections().flatMap(entry => entry.models));
    // Persist the imported values once. The client uses the same projection even before this write completes.
    ctx.inject(['settings'], () => {
        background('importing assistant settings', () => writer.write(() => {
            const previous = readPeople(live(config?.people));
            const migrated = storedPeople();
            return migrated.some((person, index) => person.individualSettings !== previous[index]?.individualSettings) ? { people: migrated } : undefined;
        }));
    });
    // ---- the assistant's own copies of its two sub-plugins ----
    const subagents = new OwnSubagents(join(dataDirectory(), 'subagents'), async (model) => await host.get('llm')?.isModelInCatalog(model.provider, model.model) === true, sessionId => settings(sessionId).workerModels);
    ctx.effect(claimOwnPresets);
    /** The assistant's own im-robot, while its row is on. */
    let robot;
    background('taking over what earlier versions stored', () => {
        const shared = (plugin) => join(dataDirectory(), '..', plugin);
        const accounts = adoptAccounts(shared('im-robot'), join(dataDirectory(), 'wechat'), people.map(person => person.id));
        const workers = adoptWorkers(shared('complete-subagent'), join(dataDirectory(), 'subagents'), new Set(people.flatMap(person => person.sessionId ?? [])));
        if (accounts + workers > 0)
            ctx.logger.info(`took over ${accounts} WeChat account(s) and ${workers} worker binding(s) from the installed plugins' folders`);
    });
    let balance = { status: 'unknown', checkedAt: 0 };
    const balances = new Map();
    const replies = new AnswerGuard();
    // im-robot replaces the entire route on each call. A final send:true can
    // reassert the destination without naming the files this turn already chose.
    const turnFiles = new Map();
    const zoneOfFolder = (cwd) => (cwd === undefined ? undefined : readProfileZone(workspaceStore(cwd).read(PROFILE_FILE))) ?? processZone();
    const chatConnected = (person, requireOnline = false) => {
        if (!assistantSettings(person).wechatEnabled || wechatStates()[person.id]?.status !== 'bound' || !robot)
            return false;
        if (!requireOnline)
            return true;
        const status = robot.status(person.id);
        return status.bound && status.enabled && status.connected && status.sessionId === person.sessionId;
    };
    const chatDelivery = (person) => (chatConnected(person) && robot?.delivery !== undefined ? robot.delivery(person.id) : undefined);
    // Everyone uses the same account. Share an in-flight request without advancing
    // another assistant's polling deadline or overwriting its last reminder.
    let checking;
    const refreshBalance = async (due = people) => {
        checking ??= queryBalance({
            account: host.get('deepseekAccount'),
            credentials: host.get('credentials'),
        }).finally(() => { checking = undefined; });
        balance = await checking;
        const current = new Set(people.map(person => person.id));
        for (const person of due)
            if (current.has(person.id))
                balances.set(person.id, balance);
        return balance;
    };
    const service = {
        settings,
        people: activePeople,
        personForSession,
        balance: sessionId => balances.get(personForSession(sessionId)?.id ?? '') ?? balance,
        refreshBalance: sessionId => refreshBalance(sessionId === undefined ? people : people.filter(person => person.sessionId === sessionId)),
        replies,
        zoneFor: session => zoneOfFolder(session === undefined ? undefined : service.personForSession(session.id)?.cwd ?? session.header.cwd),
        chatConnected,
        chatDelivery,
        routeChat: (person, sessionId, send, selected) => {
            if (!chatConnected(person) || robot === undefined)
                return { status: 'unavailable' };
            if (!send) {
                turnFiles.delete(sessionId);
                if (!robot.route(person.id, { chat: false }))
                    return { status: 'no-turn' };
                replies.routed(sessionId);
                return { status: 'kept' };
            }
            const files = selected ?? turnFiles.get(sessionId) ?? [];
            const now = Date.now();
            const turn = replies.current(sessionId);
            if (files.length > 0 && !turn?.fromUser) {
                const duplicates = findDuplicateFiles(files, chatDelivery(person), now);
                if (duplicates.length > 0)
                    return { status: 'duplicate-files', duplicates };
            }
            const quiet = quietSpanAt(assistantSettings(person), now, zoneOfFolder(person.cwd));
            const held = quiet !== undefined && !turn?.fromUser && !turn?.throughQuiet;
            const route = { chat: true, ...(held ? { notBefore: quiet.end } : {}), ...(files.length === 0 ? {} : { files }) };
            if (!robot.route(person.id, route)) {
                turnFiles.delete(sessionId);
                return { status: 'no-turn' };
            }
            replies.routed(sessionId);
            if (files.length === 0)
                turnFiles.delete(sessionId);
            else
                turnFiles.set(sessionId, files);
            return held ? { status: 'held', until: quiet.end } : { status: 'routed' };
        },
        turnFromUser: sessionId => replies.current(sessionId)?.fromUser === true,
        workState: worker => taskTracker.stateOf(worker),
        peakWindows: person => assistantSettings(person).offPeakWork ? PEAK_WINDOWS : undefined,
        takenOver: person => takenOverWorkspaces(assistantSettings(person), host.get('workspaceRegistry'), people.map(entry => entry.cwd), warn),
        wakes: person => heartbeat.wakes(person.id),
        addWake: (person, wake) => heartbeat.addWake(person.id, wake),
        beatNotes: person => heartbeat.notes(person.id),
        addBeatNote: (person, after, text) => heartbeat.addNote(person, after, text),
        cancelWakes: (person, match) => heartbeat.cancelWakes(person.id, match),
        runSubagents: (row) => { subagents.start(row); },
        runWechat: (row) => { runWechat(row); },
        delegating: () => subagents.running,
        mountDelegation: (preset, changed) => { subagents.mount(preset, changed); },
        updateSettings: (personId, patch) => writer.write(() => {
            let changed = false;
            const merged = storedPeople().map((person) => {
                if (person.id !== personId)
                    return person;
                changed = true;
                const next = storedSettings({ ...person.settings, ...patch });
                const { settings: _old, ...rest } = person;
                return { ...rest, ...(Object.keys(next).length === 0 ? {} : { settings: next }) };
            });
            return changed ? { people: merged } : undefined;
        }),
    };
    ctx.provide('dshAssisstant', service);
    const presetOfSession = (session) => {
        const preset = host.get('agentPresets')?.presetForSession(session);
        return typeof preset === 'string' ? preset : undefined;
    };
    // ---- delegation ----
    const pushWorkerModels = () => { subagents.setChildModels(workerModels()); };
    pushWorkerModels();
    // ---- the conversation's title: its assistant's name ----
    const titles = new TitlePin({
        titles: () => host.get('sessionTitle'),
        nameOf: sessionId => service.personForSession(sessionId)?.name,
        warn,
    });
    const assistantRoot = (session) => session.header.parentSession === undefined && presetOfSession(session) === PRESET_ID;
    const retitle = () => {
        for (const agent of host.get('agents').list()) {
            if (assistantRoot(agent.session))
                titles.apply(agent.session);
        }
    };
    host.on('agent/created', guarded(warn, 'title', ({ agent }) => {
        if (assistantRoot(agent.session))
            queueMicrotask(() => { titles.apply(agent.session); });
    }));
    // ---- the task board follows each task's worker ----
    const taskTracker = new TaskTracker({ now: Date.now, warn, folderOf: sessionId => service.personForSession(sessionId)?.cwd });
    /** The assistants' agents whose messages the tracker sees, each with what puts their methods back. */
    const watched = new Map();
    const watchAgent = (agent) => {
        if (!assistantRoot(agent.session) || watched.has(agent))
            return;
        watched.set(agent, watchSettlements(agent, (message) => {
            taskTracker.observe(agent.session.id, message);
            // The host's own model research reports to no one.
            const settled = settledState(message);
            return settled !== undefined && research.settled(settled.worker, settled.state);
        }));
    };
    for (const agent of host.get('agents').list())
        watchAgent(agent);
    host.on('agent/created', guarded(warn, 'task board', ({ agent }) => { watchAgent(agent); }));
    host.on('agent/disposed', guarded(warn, 'task board', ({ agent }) => {
        replies.close(agent.session.id);
        watched.get(agent)?.();
        watched.delete(agent);
    }));
    ctx.effect(() => () => {
        for (const stop of watched.values())
            stop();
        watched.clear();
    });
    // ---- the assistant list ----
    const creating = new Set();
    const reconcile = async () => {
        const controller = host.get('sessionController');
        if (controller === undefined)
            return;
        let conflicts = folderConflicts(people);
        if (JSON.stringify(conflicts) !== JSON.stringify(live(config?.folderConflicts) ?? {})) {
            await writer.write(() => {
                const current = folderConflicts(storedPeople());
                return JSON.stringify(current) === JSON.stringify(live(config.folderConflicts) ?? {}) ? undefined : { folderConflicts: current };
            });
            conflicts = folderConflicts(people);
        }
        for (const person of needingSessions(people)) {
            if (conflicts[person.id])
                continue;
            if (creating.has(person.id))
                continue;
            creating.add(person.id);
            try {
                prepareFolder(person);
                const { sessionId } = await controller.create({ cwd: person.cwd, agentPreset: PRESET_ID });
                await writer.write(() => {
                    const merged = mergePeople(storedPeople(), new Map([[person.id, { sessionId }]]));
                    return merged === undefined ? undefined : { people: merged };
                });
                if (robot !== undefined) {
                    const state = robot.status(person.id);
                    if (state.bound && state.sessionId === undefined) {
                        try {
                            await robot.bind(person.id, { sessionId });
                            robot.setBindingOptions(person.id, robotOptions(person));
                        }
                        catch (error) {
                            warn(`could not rebind WeChat for ${person.name}: ${String(error)}`);
                        }
                    }
                }
                note(sessionId, greetingText(person, readProfileZone(workspaceStore(person.cwd).read(PROFILE_FILE))));
            }
            catch (error) {
                warn(`could not create the conversation for ${person.name}: ${String(error)}`);
            }
            finally {
                creating.delete(person.id);
            }
        }
    };
    // ---- workspace ZIP import and export ----
    let archiveNonce = readArchiveRequest(live(config?.archiveRequest))?.nonce;
    // Serialize ZIP transfers with deletion so neither sees a half-cleaned workspace.
    let workspaceQueue = Promise.resolve();
    const handleArchive = () => {
        const request = readArchiveRequest(live(config?.archiveRequest));
        if (request === undefined || request.nonce === archiveNonce)
            return workspaceQueue;
        const { nonce, folder } = request;
        archiveNonce = nonce;
        const run = async () => {
            let result;
            try {
                if (!isAbsolute(folder))
                    throw new Error('Choose an absolute workspace or export folder.');
                if (request.action === 'export') {
                    const person = storedPeople().find(entry => entry.id === request.personId);
                    if (person?.cwd === undefined)
                        throw new Error('The assistant has no workspace to export.');
                    const file = await exportWorkspace(person.cwd, folder, person);
                    result = { nonce, file };
                }
                else {
                    if (!isAbsolute(request.file))
                        throw new Error('Choose a local ZIP file.');
                    const cwd = await realpath(folder);
                    const id = randomUUID().replaceAll('-', '');
                    const checkWorkspace = () => {
                        const current = storedPeople();
                        const ownerId = folderConflicts([...current, { id, name: 'Assistant', cwd }])[id];
                        if (ownerId !== undefined) {
                            const owner = current.find(entry => entry.id === ownerId);
                            throw new Error(`This folder overlaps the workspace of ${owner?.name ?? 'another assistant'}.`);
                        }
                    };
                    checkWorkspace();
                    const identity = await importWorkspace(request.file, cwd, checkWorkspace);
                    const person = { ...identity, id, cwd, individualSettings: true };
                    await writer.write(() => ({ people: [...storedPeople(), person] }));
                    if (!storedPeople().some(entry => entry.id === id))
                        throw new Error('The workspace was imported, but the assistant could not be saved.');
                    result = { nonce, personId: id };
                }
            }
            catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                warn(`workspace ZIP ${request.action} failed: ${reason}`);
                result = { nonce, error: reason };
            }
            await writer.write(() => ({ archiveResult: result }));
        };
        workspaceQueue = workspaceQueue.then(run, run);
        return workspaceQueue;
    };
    // ---- WeChat ----
    const writeState = (personId, state) => writer.write(() => {
        const states = wechatStates();
        if (state === null) {
            if (!(personId in states))
                return undefined;
            delete states[personId];
        }
        else {
            states[personId] = state;
        }
        return { wechatState: states };
    });
    const link = new WechatLink({
        robot: () => robot,
        people: activePeople,
        writeState,
        readState: personId => wechatStates()[personId],
        warn,
        bound: (personId, sessionId) => {
            turnFiles.delete(sessionId);
            const person = people.find(entry => entry.id === personId);
            if (person !== undefined)
                background('WeChat options', () => robot?.setBindingOptions(person.id, robotOptions(person)));
            note(sessionId, introductionText(), true);
        },
    });
    link.seen(readWechatRequest(live(config?.wechatRequest)));
    ctx.effect(() => () => link.dispose());
    /** @returns what im-robot should know about one assistant's account. */
    const robotOptions = (person) => {
        const { wechatEnabled, wechatReplyMaxChars } = assistantSettings(person);
        return {
            enabled: wechatEnabled,
            replyMaxChars: wechatReplyMaxChars,
            ...(person.cwd === undefined ? {} : { mediaDir: wechatFolder(person.cwd) }),
        };
    };
    /** Give each bound account its assistant's options; an account not logged in has none to change. */
    const pushRobotOptions = () => {
        const states = wechatStates();
        for (const person of activePeople()) {
            if (states[person.id]?.status !== 'bound')
                continue;
            background('WeChat options', () => robot?.setBindingOptions(person.id, robotOptions(person)));
        }
    };
    /** Say on the page that WeChat is off once its row has been gone for a while; a row that only restarts is back before that. */
    let absent;
    const watchRobot = () => {
        clearTimeout(absent);
        absent = setTimeout(() => {
            if (robot !== undefined)
                return;
            for (const person of people)
                background('WeChat state', () => link.stopped(person.id));
        }, ROBOT_ABSENT_MS);
        absent.unref?.();
    };
    watchRobot();
    ctx.effect(() => () => clearTimeout(absent));
    const runWechat = (row) => {
        const own = startWechat(row, {
            directory: join(dataDirectory(), 'wechat'),
            status: (bindingId, status) => { background('WeChat status', () => link.syncStatus(bindingId, status)); },
            choosingRoute: sessionId => replies.current(sessionId)?.choosing === true,
        });
        robot = own;
        row.effect(() => () => {
            if (robot !== own)
                return;
            turnFiles.clear();
            robot = undefined;
            watchRobot();
        });
        pushRobotOptions();
        for (const person of people)
            background('WeChat state', () => link.ready(person.id));
    };
    // An installed im-robot that already runs one of the assistant's accounts, from before they were kept apart, lets go of it.
    ctx.inject(['imRobot'], (scope) => {
        background('an installed im-robot', () => {
            const other = scope.get('imRobot');
            for (const person of people)
                if (other?.status(person.id).bound === true)
                    other.setBindingOptions(person.id, { enabled: false });
        });
    });
    // A stored request is never replayed at startup. Ordinary configuration removals do not touch disk.
    let removalNonce = readRemovalRequest(live(config?.removalRequest))?.nonce;
    const handleRemoval = () => {
        const request = readRemovalRequest(live(config?.removalRequest));
        if (!request || request.nonce === removalNonce)
            return workspaceQueue;
        const { personId, nonce } = request;
        removalNonce = nonce;
        const run = async () => {
            try {
                const cwd = removalWorkspace(storedPeople(), request);
                removing = personId;
                await link.forget(personId, true);
                // SettingsWriter retries nested transactions. Never run the destructive step twice.
                let cleared = false;
                await writer.write(() => {
                    const current = storedPeople();
                    if (!cleared) {
                        clearAssistantRecords(current, request, cwd);
                        cleared = true;
                    }
                    else if (removalWorkspace(current, request) !== cwd) {
                        throw new Error('工作区已变更，请重新打开设置。');
                    }
                    return { people: current.filter(person => person.id !== personId), removalResult: { nonce } };
                });
                if (storedPeople().some(person => person.id === personId))
                    throw new Error('无法保存助理列表。');
            }
            catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                warn('Assistant removal failed: ' + reason);
                await writer.write(() => ({ removalResult: { nonce, error: reason } }));
            }
            finally {
                removing = undefined;
            }
        };
        workspaceQueue = workspaceQueue.then(run, run);
        return workspaceQueue;
    };
    // ---- the task board's requests ----
    const board = new BoardRequests({ people: activePeople, warn });
    board.seen(readBoardRequest(live(config?.boardRequest)));
    // A QR code or a scan in progress cannot survive a restart.
    background('QR code expiry', () => writer.write(() => {
        const states = wechatStates();
        let changed = false;
        for (const [personId, state] of Object.entries(states)) {
            if (state.status !== 'qr' && state.status !== 'scanned')
                continue;
            states[personId] = { status: 'expired', reason: '二维码已过期，请重新绑定。', updatedAt: Date.now() };
            changed = true;
        }
        return changed ? { wechatState: states } : undefined;
    }));
    // ---- system notes, the watchdog, and the heartbeat ----
    const submitNote = async (sessionId, text, throughQuiet = false) => {
        const controller = host.get('sessionController');
        if (!controller)
            throw new Error('Session controller is unavailable');
        await sendHostNote(controller, sessionId, text, throughQuiet);
    };
    const note = (sessionId, text, throughQuiet = false) => {
        submitNote(sessionId, text, throughQuiet).catch((error) => { warn(`could not send a system note to ${sessionId}: ${String(error)}`); });
    };
    const chatFallback = new ChatFallback({
        person: personForSession,
        primary: () => host.get('agentDefaultModel')?.currentSelection(),
        stream: request => {
            const llm = host.get('llm');
            if (!llm)
                throw new Error('DSH model service is unavailable.');
            return llm.stream(request);
        },
        warn,
    });
    // Reminders never visit either model. Standard conversations and workers pass through untouched.
    host.on('llm/stream', ((options, next) => {
        if (!options?.sessionId || !personForSession(options.sessionId))
            return next();
        const text = reminderReply(options.messages ?? []);
        return text === undefined ? chatFallback.handle(options, next) : replyStream(text);
    }), { global: true, prepend: true });
    // Skip llm-retry for a terminal backup failure in the same turn and session.
    host.on('agent/request-finish', ((payload, next) => {
        if (payload.reason.kind === 'error' && chatFallback.stopsRetry(payload.signal, payload.agent.session.id)) {
            return Promise.resolve(undefined);
        }
        return next();
    }), { global: true, prepend: true });
    const migration = new WorkspaceMigration(join(dataDirectory(), 'layout.json'), warn, person => heartbeat.recordImport(person));
    const prepareFolder = (person) => migration.prepare(person);
    const watchdog = new Watchdog({
        now: Date.now,
        stallMs: assistant => assistantSettings(service.personForSession(assistant)).watchdogStallMinutes * 60_000,
        cancel: (sessionId) => {
            try {
                host.get('sessionController')?.cancel({ sessionId });
            }
            catch (error) {
                warn(`the watchdog could not stop ${sessionId}: ${String(error)}`);
            }
        },
        notify: note,
        notifyLead: (leadSessionId, text) => {
            const agent = host.get('agents').get(leadSessionId);
            if (agent === undefined)
                note(leadSessionId, text);
            else
                noteAgent(agent, text);
        },
    });
    /** @returns whether any live agent was started by this session (a worker, or a worker's nested worker). */
    const hasWorkers = (sessionId) => {
        for (const agent of host.get('agents').list()) {
            if (agent.session.header.parentSession === sessionId)
                return true;
        }
        return false;
    };
    const runningNow = (sessionId) => host.get('agents').get(sessionId)?.status === 'running';
    // ---- what is running, for the next start of the app ----
    const ledger = new WorkLedger({ now: Date.now, running: runningNow, warn, directory: join(dataDirectory(), 'work'), launch: launchId() });
    for (const person of people)
        if (person.sessionId !== undefined)
            ledger.open(person.sessionId);
    ctx.effect(() => () => ledger.dispose());
    /** Follow the turns of an assistant conversation, its workers, and their nested workers. */
    const follow = (session, assistant, event) => {
        if (service.personForSession(assistant) === undefined)
            return;
        if (event.type === 'turn/start')
            ledger.started(session.id, assistant, session.header.parentSession);
        else if (event.type === 'turn/end')
            ledger.ended(session.id, assistant, event.data);
        else if (event.type === 'subagent/catalog') {
            const { childId, label } = (event.data ?? {});
            if (typeof childId === 'string' && typeof label === 'string')
                ledger.nameTask(childId, label);
        }
    };
    /** Each worker's parent session, as its events name it: a nested worker's is the worker that started it. */
    const parents = new Map();
    /** @returns the assistant conversation a worker works for, through any worker between them. */
    const rootOf = (sessionId) => {
        let current = sessionId;
        for (let hop = 0; hop < 4; hop++) {
            if (service.personForSession(current) !== undefined)
                return current;
            const parent = parents.get(current);
            if (parent === undefined)
                return current;
            current = parent;
        }
        return current;
    };
    host.on('session/event', guarded(warn, 'session event', (session, event) => {
        const preset = presetOfSession(session);
        if (preset === PRESET_ID) {
            replies.follow(session.id, event, personForSession(session.id)?.id, session);
            watchdog.observe(session.id, 'assistant', session.id, event.type);
            follow(session, session.id, event);
            if (event.type === 'session/title' && session.header.parentSession === undefined) {
                titles.observe(session, event.data);
            }
            else if (event.type === 'user/message') {
                if (event.data?.source?.kind === 'user') {
                    const person = service.personForSession(session.id);
                    if (person !== undefined)
                        research.used(person.id);
                }
            }
            else if (event.type === 'turn/start' || event.type === 'turn/end') {
                turnFiles.delete(session.id);
            }
        }
        else if (preset === WORKER_PRESET_ID) {
            const parent = session.header.parentSession;
            if (parent === undefined)
                watchdog.observe(session.id, 'worker', session.id, event.type);
            else {
                parents.set(session.id, parent);
                const assistant = rootOf(parent);
                watchdog.observe(session.id, 'worker', assistant, event.type, parent === assistant ? undefined : parent);
                follow(session, assistant, event);
                if (event.type === 'turn/start' && parent === assistant)
                    taskTracker.started(assistant, session.id);
            }
            // Only a running worker needs its parent; one keeps it while its nested workers may still be running.
            if (event.type === 'turn/end' && !hasWorkers(session.id))
                parents.delete(session.id);
        }
    }));
    const heartbeat = new Heartbeat({
        now: Date.now,
        people: activePeople,
        zoneFor: person => zoneOfFolder(person.cwd),
        read: readOptionalText,
        running: runningNow,
        chatConnected,
        sendNote: submitNote,
        start: (person) => {
            const report = person.sessionId === undefined || host.get('sessionController') === undefined ? undefined : ledger.report(person.sessionId);
            if (report === undefined || person.cwd === undefined)
                return report;
            const working = parseTasks(workspaceStore(person.cwd).read(TASKS_FILE)).filter(task => task.status === 'working').map(taskLine);
            return working.length === 0 ? report : { ...report, working };
        },
        startTold: (person) => { if (person.sessionId !== undefined)
            ledger.told(person.sessionId); },
        remind: (person, sessionId, due, delivery) => {
            const binding = wechatStates()[person.id];
            const boundAt = binding?.status === 'bound' && assistantSettings(person).wechatEnabled ? binding.boundAt ?? 0 : undefined;
            return deliverReminders(person.cwd, due, delivery, {
                boundAt,
                app: text => submitNote(sessionId, text),
                chat: text => {
                    if (!robot)
                        throw new Error('WeChat is not connected');
                    robot.send(person.id, text);
                },
                now: Date.now,
                warn: message => warn(`${person.name}: ${message}`),
            });
        },
        prepare: prepareFolder,
        tidy: person => (person.cwd === undefined ? undefined : tidyView(workspaceStore(person.cwd), zoneOfFolder(person.cwd), Date.now())),
        prune: (person, run, now, zone) => {
            const { completedTaskDays, wechatMediaDays } = assistantSettings(person);
            pruneRecords(workspaceStore(person.cwd), zone, now, completedTaskDays, run);
            run('wechat', () => {
                const removed = pruneOldFiles(wechatFolder(person.cwd), wechatMediaDays, now, inboxDownload);
                if (removed > 0)
                    ctx.logger.info(`removed ${removed} WeChat file(s) of ${person.name} older than ${wechatMediaDays} days`);
            });
            run('temp', () => { pruneOldFiles(join(person.cwd, ASSISTANT_FOLDER, TEMP_FOLDER), TEMP_DAYS, now, temporaryAsset); });
        },
        chatWindow: (person) => {
            if (!chatConnected(person))
                return undefined;
            return robot?.status(person.id).windowClosesAt;
        },
        sendChat: (person, text) => {
            if (robot === undefined)
                throw new Error('WeChat is not running');
            robot.send(person.id, text);
        },
        inPeak: (at, person) => {
            const windows = service.peakWindows(person);
            return windows !== undefined && peakSpanAt(windows, at) !== undefined;
        },
        warn,
        directory: join(dataDirectory(), 'heartbeat'),
    });
    for (const person of people) {
        if (!person.sessionId)
            continue;
        try {
            prepareFolder(person);
            heartbeat.observe(person);
        }
        catch (error) {
            warn(`could not lay out the assistant folder of ${person.name}: ${String(error)}`);
        }
    }
    // ---- worker models looked up by the host ----
    const research = new ModelResearch({
        file: join(dataDirectory(), 'model-research.json'),
        now: Date.now,
        warn,
        models: workerModels,
        owners: () => selections().filter(owner => owner.ready),
        listed: async (provider) => {
            const llm = host.get('llm');
            if (llm === undefined)
                return undefined;
            if (!llm.listProviders().some(entry => entry.id === provider))
                return new Set();
            return new Set((await llm.listModels(provider)).map(entry => entry.id));
        },
        notes: () => subagents.notes(),
        removeNotes: keys => subagents.removeNotes(keys),
        fingerprint: async (model) => {
            try {
                const llm = host.get('llm');
                return llm?.resolveModelInfo === undefined ? undefined : fingerprintOf(await llm.resolveModelInfo(model.provider, model.model));
            }
            catch (error) {
                warn(`model info ${model.provider}/${model.model}: ${String(error)}`);
                return undefined;
            }
        },
        offPeak: (at, id) => {
            const windows = service.peakWindows(people.find(entry => entry.id === id));
            return windows === undefined || peakSpanAt(windows, at) === undefined;
        },
        start: async (preferred, run, models) => {
            const person = activePeople().find(entry => entry.id === preferred);
            if (person?.sessionId === undefined || person.cwd === undefined || !subagents.running)
                return undefined;
            const stillActive = () => {
                const current = personForSession(person.sessionId);
                return current?.id === person.id && current.cwd === person.cwd;
            };
            const resolved = await host.get('sessionController')?.resolveAgent(person.sessionId);
            if (resolved === undefined || !('agent' in resolved) || !stillActive())
                return undefined;
            const worker = await subagents.startWorker(resolved.agent, run);
            // A research worker may have entered the catalog during a delegation.
            // Its report is consumed here, so it cannot be a parallel sibling.
            replies.removeWorker(resolved.agent.session, worker);
            if (!stillActive())
                return worker;
            // The worker runs now: nothing after this may lose it.
            try {
                const store = workspaceStore(person.cwd);
                const title = `更新模型信息：${models.map(model => model.slice(model.indexOf('/') + 1)).join('、')}`;
                const added = editTasks(store.readForChange(TASKS_FILE), { action: 'add', title, detail: '查这些模型擅长和不擅长什么、各档推理强度适合什么活，记进员工模型的说明里。', worker }, Date.now(), undefined, id => taskTracker.stateOf(id));
                if (added.ok)
                    store.write(TASKS_FILE, added.text);
            }
            catch (error) {
                warn(`model research: could not file worker ${worker} on the task board of ${person.name}: ${String(error)}`);
            }
            return worker;
        },
    });
    const researchSoon = () => { background('model research', () => research.check()); };
    let researchedModels = JSON.stringify(selections());
    const firstResearch = setTimeout(researchSoon, 60_000);
    firstResearch.unref?.();
    const hourly = setInterval(researchSoon, 3_600_000);
    hourly.unref?.();
    ctx.effect(() => () => {
        clearTimeout(firstResearch);
        clearInterval(hourly);
    });
    host.on('llm/adapters-updated', guarded(warn, 'model research', researchSoon));
    host.on('llm/models-updated', guarded(warn, 'model research', (provider) => {
        if (workerModels().some(model => model.provider === provider))
            researchSoon();
    }));
    const minute = setInterval(guarded(warn, 'minute timer', () => {
        const due = people.filter(person => Date.now() - (balances.get(person.id)?.checkedAt ?? 0) >= assistantSettings(person).balanceCheckMinutes * 60_000);
        if (due.length > 0)
            background('balance timer', () => refreshBalance(due));
        watchdog.tick();
        ledger.alive();
    }), 60_000);
    minute.unref?.();
    ctx.effect(() => () => clearInterval(minute));
    // Align the heartbeat with clock minutes even after a late tick or sleep.
    // Balance and watchdog checks keep their existing elapsed-time cadence.
    ctx.effect(() => {
        const tick = guarded(warn, 'heartbeat timer', () => heartbeat.tick());
        const schedule = () => setTimeout(() => {
            timer = schedule();
            tick();
        }, 60_000 - Date.now() % 60_000).unref();
        let timer = schedule();
        return () => { clearTimeout(timer); heartbeat.flush(); };
    });
    // ---- what earlier versions left among the host's automation tasks ----
    ctx.inject(['schedule'], (scope) => {
        background('automation task clean-up', async () => {
            const schedule = scope.get('schedule');
            if (schedule === undefined)
                return;
            for (const person of people) {
                if (person.sessionId !== undefined)
                    await clearAutomationTasks(schedule, person.sessionId);
            }
        });
    });
    // ---- permanent session deletions from outside assistant settings ----
    host.on('workspace/session-deleted', guarded(warn, 'deleted session', (payload) => {
        const ids = (payload?.sessionIds ?? []).filter((id) => typeof id === 'string' && id !== '');
        if (ids.length === 0)
            return;
        const gone = new Set(ids);
        robot?.detachSessions?.(ids);
        const affected = activePeople().filter(person => person.sessionId !== undefined && gone.has(person.sessionId));
        if (affected.length === 0)
            return;
        for (const person of affected) {
            const sid = person.sessionId;
            watchdog.forget(sid);
            ledger.forget(sid);
            turnFiles.delete(sid);
            replies.close(sid);
        }
        background('deleted assistant session', async () => {
            await writer.write(() => {
                const current = storedPeople();
                let changed = false;
                const updated = current.map((person) => {
                    if (person.id === removing || person.sessionId === undefined || !gone.has(person.sessionId))
                        return person;
                    changed = true;
                    const { sessionId: _removed, ...rest } = person;
                    return rest;
                });
                return changed ? { people: updated } : undefined;
            });
            await reconcile();
        });
    }));
    // ---- the balance ----
    ctx.inject(['deepseekAccount'], () => { background('balance', refreshBalance); });
    background('balance', refreshBalance);
    // ---- reacting to settings changes ----
    host.on('loader/volatile-update', guarded(warn, 'settings update', () => {
        const next = storedPeople();
        for (const person of removedPeople(people, next)) {
            if (person.id !== removing)
                background('WeChat unbinding', () => link.forget(person.id));
            heartbeat.forget(person.id);
            balances.delete(person.id);
            if (person.sessionId !== undefined) {
                watchdog.forget(person.sessionId);
                ledger.forget(person.sessionId);
            }
        }
        people = next;
        for (const person of next)
            heartbeat.observe(person);
        const ticked = JSON.stringify(selections());
        if (ticked !== researchedModels) {
            pushWorkerModels();
            researchedModels = ticked;
            researchSoon();
        }
        retitle();
        background('assistant list', reconcile);
        background('WeChat request', () => link.handle(readWechatRequest(live(config?.wechatRequest))));
        background('task board request', () => { board.handle(readBoardRequest(live(config?.boardRequest))); });
        background('workspace ZIP request', handleArchive);
        background('assistant removal', handleRemoval);
        pushRobotOptions();
    }));
    ctx.inject(['sessionController', 'settings'], () => { background('assistant list', reconcile); });
}
