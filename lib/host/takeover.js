/**
 * The standard workspaces an assistant takes over (the user's request,
 * 2026-12-14): the folders registered for the host's ordinary conversations,
 * where its workers may then work as in its own folder. Only the files: the
 * conversations in them stay the user's. This module picks them by the
 * assistant's settings, tells the assistant about them, and keeps them
 * registered as writable folders of its conversation, which is what lets the
 * assistant start workers in them and approve their writes there.
 * @module dsh-assisstant/host/takeover
 */
import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { ASSISTANT_FOLDER } from "../shared/files.js";
import { within } from "./files.js";
/** @returns the real path of a folder, or undefined when it is not one. */
function realFolder(path) {
    try {
        const real = realpathSync(path);
        return statSync(real).isDirectory() ? real : undefined;
    }
    catch {
        return undefined;
    }
}
/** Existing assistants keep their data. Block a new overlapping root before creating anything. */
export function folderConflicts(people) {
    const issues = Object.create(null);
    const roots = [];
    const ordered = [...people].sort((a, b) => Number(!!b.sessionId) - Number(!!a.sessionId));
    for (const person of ordered) {
        if (!person.cwd)
            continue;
        const path = realFolder(person.cwd) ?? resolve(person.cwd);
        const owner = roots.find(root => within(root.path, path) || within(path, root.path))?.person;
        if (owner) {
            issues[person.id] = owner.id;
            if (!person.sessionId)
                continue;
            issues[owner.id] ??= person.id;
        }
        roots.push({ person, path });
    }
    return issues;
}
/**
 * The standard workspaces an assistant has taken over. A workspace whose folder
 * is gone is left out, and so is one that holds an assistant's own folder (this
 * one's or another's): its workers would reach that assistant's records.
 * @param settings - the assistant's choice.
 * @param registry - the host's workspace registry; without it there is none.
 * @param assistantFolders - every assistant's folder.
 * @param warn - report registry failures without granting access to an unresolved folder.
 * @returns the workspaces in the registry's order, by real folder, without repeats.
 */
export function takenOverWorkspaces(settings, registry, assistantFolders, warn = console.warn) {
    if (settings.takeover === 'none' || registry === undefined)
        return [];
    let registered;
    try {
        registered = registry.list();
    }
    catch (error) {
        warn(`Could not list standard workspaces: ${String(error)}`);
        return [];
    }
    const ticked = new Set(settings.takeoverPaths ?? []);
    const assistants = assistantFolders.flatMap(folder => (folder === undefined ? [] : [realFolder(folder) ?? folder]));
    const seen = new Set();
    const workspaces = [];
    for (const { defaultEnvironmentId, title } of registered) {
        // Use the same main directory as the settings page. Other environment resources are not grants.
        let path;
        try {
            path = registry.environments.mainDirectory(defaultEnvironmentId);
        }
        catch (error) {
            warn(`Could not resolve the folder of workspace ${title}: ${String(error)}`);
            continue;
        }
        if (typeof path !== 'string' || !isAbsolute(path))
            continue;
        const real = realFolder(path);
        if (real === undefined || seen.has(real))
            continue;
        if (settings.takeover === 'some' && !ticked.has(path) && !ticked.has(real))
            continue;
        if (assistants.some(folder => within(real, folder) || within(join(folder, ASSISTANT_FOLDER), real)))
            continue;
        seen.add(real);
        workspaces.push({ path: real, title: typeof title === 'string' && title.trim() !== '' ? title.trim() : basename(real) });
    }
    return workspaces;
}
/**
 * What the assistant reads about the workspaces it took over.
 * @param workspaces - the workspaces.
 * @param mode - the assistant's permission.
 * @returns the context, or an empty string when it took over none.
 */
export function takeoverText(workspaces, mode) {
    if (workspaces.length === 0)
        return '';
    const lines = [
        '# Standard workspaces you took over',
        '',
        'Besides the workspace folder, these folders are yours to work in through workers. They are the user\'s standard workspaces: folders they also work in with this app\'s ordinary conversations.',
        '',
        ...workspaces.map(workspace => `- ${workspace.title}: ${workspace.path}`),
        '',
        'When a request is about one of them (by its name, or by what is in it), start the worker with that folder, or a folder inside it, as `cwd`. Approve write access inside them as inside the workspace folder. `im_route` sends files from them, and `media_copy` copies into them, by their full path.',
        'The user may be changing the same files in their own conversations, so have workers change only what the task needs, and never delete, move, or reorganize what is there unasked. Those conversations are theirs: you know only the folders. Your own records stay in the workspace folder\'s `.assistant/`.',
    ];
    if (mode === 'read-only')
        lines.push('', 'This assistant is read-only now, so nothing in them can be changed either.');
    return lines.join('\n');
}
/**
 * The taken-over folders registered as writable for each assistant
 * conversation. The host keeps such a registration only while the session it
 * names lives and saves none, so every new agent of the conversation registers
 * them again; a change of the settings shows at the conversation's next step.
 */
export class WritableRoots {
    policy;
    warn;
    held = new Map();
    /**
     * @param policy - the host's sandbox policy, when it has one.
     * @param warn - reports a folder the host refused.
     */
    constructor(policy, warn) {
        this.policy = policy;
        this.warn = warn;
    }
    /**
     * Make a session's registrations the given folders.
     * @param session - the assistant conversation's live session.
     * @param folders - real folders.
     */
    sync(session, folders) {
        let entry = this.held.get(session.id);
        // A restored conversation is a new session object: what the old one held went with it.
        if (entry !== undefined && entry.session !== session) {
            this.drop(session.id);
            entry = undefined;
        }
        const wanted = new Set(folders);
        if (entry === undefined) {
            if (wanted.size === 0)
                return;
            entry = { session, roots: new Map() };
            this.held.set(session.id, entry);
        }
        for (const [folder, dispose] of entry.roots) {
            if (wanted.has(folder))
                continue;
            entry.roots.delete(folder);
            this.release(dispose);
        }
        const service = wanted.size === 0 ? undefined : this.policy();
        for (const folder of wanted) {
            if (service === undefined || entry.roots.has(folder))
                continue;
            try {
                entry.roots.set(folder, service.registerWritableRoot(session, folder));
            }
            catch (error) {
                this.warn(`${folder} could not be made writable for ${session.id}: ${String(error)}`);
            }
        }
        if (entry.roots.size === 0)
            this.held.delete(session.id);
    }
    /** @returns the folders registered for a session. */
    folders(sessionId) {
        return [...this.held.get(sessionId)?.roots.keys() ?? []];
    }
    /** Remove the registrations of a session that ended; a newer session of the same conversation keeps its own. */
    forget(session) {
        if (this.held.get(session.id)?.session === session)
            this.drop(session.id);
    }
    /** Remove every registration. */
    dispose() {
        for (const sessionId of [...this.held.keys()])
            this.drop(sessionId);
    }
    drop(sessionId) {
        const entry = this.held.get(sessionId);
        if (entry === undefined)
            return;
        this.held.delete(sessionId);
        for (const dispose of entry.roots.values())
            this.release(dispose);
    }
    release(dispose) {
        try {
            dispose();
        }
        catch (error) {
            this.warn(`a writable folder could not be released: ${String(error)}`);
        }
    }
}
