/**
 * The host has the worker models looked up by itself (the user's request,
 * 2026-12-11), instead of asking the assistant to start the research beside
 * other work: a ticked model with no note in complete-subagent's notes table, a
 * note more than 90 days old, or a model the host now describes differently
 * (another name, context window, or set of reasoning efforts) gets one worker,
 * with no folder, that searches the web and records each model with
 * `model_notes_set` itself.
 *
 * - Only ticked models still in the DSH catalog are researched. Others keep
 *   their notes untouched for 90 consecutive days of inactivity.
 * - New and changed models are looked up at once; models whose notes only grew
 *   old wait for DeepSeek's off-peak hours, like other work that can wait.
 * - One research worker runs at a time; a model whose research failed waits a
 *   day before the next try. The first time it runs, the models that already
 *   have notes have their description written down, not researched.
 * - An eligible assistant owns the worker, preferring the last used. The worker
 *   inherits that conversation's live model and reasoning effort. Its task
 *   appears on that board like any other. Its report goes to
 *   no one (the settings row drops the notice), so the assistant is never woken
 *   for it.
 * @module dsh-assisstant/host/model-research
 */
import { readJson, writeJson } from "./files.js";
/** How old a note may grow before the model is looked up again. */
export const STALE_DAYS = 90;
const DAY_MS = 86_400_000;
/** Independent of the age of a note when its model becomes unavailable. */
export const RETENTION_MS = 90 * DAY_MS;
/** How long a model whose research failed waits for the next try. */
export const RETRY_MS = DAY_MS;
/** How long a research worker may run before it counts as lost (the app closed under it, say). */
export const RUN_LIMIT_MS = 6 * 3_600_000;
/** @returns the day of an instant in this computer's zone, as complete-subagent dates its notes. */
function localDay(at) {
    const day = new Date(at);
    const pad = (value) => String(value).padStart(2, '0');
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}
/** @returns `provider/model`. */
function keyOf(model) {
    return `${model.provider}/${model.model}`;
}
/**
 * The task the research worker gets.
 * @param models - the models.
 * @returns the prompt.
 */
export function researchPrompt(models) {
    const lines = models.map(model => `- ${keyOf(model)}`);
    return [
        'Look up these AI models on the web, so the assistant can tell which of them suits which work:',
        ...lines,
        '',
        'For each one, read its provider\'s documentation, model card, and pricing, and independent evaluations. Then record it with `model_notes_set`: '
            + 'what it does well; what it does poorly, its speed and price included; which of its reasoning efforts suits light, normal, and hard work; and the pages you used. '
            + 'Record every model, even when little can be found, and say so in its notes then.',
        'If a model is no longer offered by `model_notes_set`, skip it without retrying. If all were withdrawn, report `Status: nothing to do`.',
        'This is background work no one is waiting for: nothing goes to the user, you write no file, and you ask no one anything.',
        'Your report: `Status: done` when every still available model is recorded, `Status: failed` with an `Error:` line when one could not be, and one line on what you recorded.',
    ].join('\n');
}
/** Has the worker models looked up when their notes are missing, old, or describe another model. */
export class ModelResearch {
    deps;
    busy = false;
    pending = false;
    state;
    constructor(deps) {
        this.deps = deps;
    }
    /** @returns the research worker now, if one runs. */
    get worker() {
        return this.load().running?.worker;
    }
    /**
     * An assistant was used; the next research goes under it.
     * @param assistant - its id in the assistant list.
     */
    used(assistant) {
        const state = this.load();
        if (state.lastAssistant === assistant)
            return;
        state.lastAssistant = assistant;
        this.save();
    }
    /**
     * A worker settled.
     * @param worker - its id.
     * @param state - where it ended.
     * @returns whether it was the research worker, whose notice goes to no one.
     */
    settled(worker, state) {
        const kept = this.load();
        const running = kept.running;
        if (running === undefined || running.worker !== worker)
            return false;
        // A worker blocked on the user cannot be: this one asks no one. It stays running until it ends or its time runs out.
        if (state.status === 'working')
            return true;
        const now = this.deps.now();
        const checked = new Map((this.deps.notes() ?? []).map(note => [note.model, note.checked]));
        const since = localDay(running.startedAt);
        for (const { model, fingerprint } of running.models) {
            if (kept.inactiveSince[model] !== undefined || !this.deps.models().some(entry => keyOf(entry) === model))
                continue;
            const recorded = (checked.get(model) ?? '') >= since;
            if (recorded && fingerprint !== undefined)
                kept.fingerprints[model] = fingerprint;
            if (recorded)
                delete kept.failed[model];
            else
                kept.failed[model] = now;
        }
        delete kept.running;
        this.save();
        if (this.deps.owners !== undefined)
            void this.check();
        return true;
    }
    /** Look at the models now and start the research when it is due; never throws. */
    async check() {
        if (this.busy) {
            this.pending = true;
            return;
        }
        this.busy = true;
        try {
            do {
                this.pending = false;
                try {
                    await this.run();
                }
                catch (error) {
                    this.deps.warn(`model research: ${String(error)}`);
                }
            } while (this.pending);
        }
        finally {
            this.busy = false;
        }
    }
    /** Read each ticked provider once. A failed catalog read cannot confirm a removal or a return. */
    async reconcile(notes) {
        const state = this.load();
        const models = this.deps.models();
        const catalogs = new Map();
        await Promise.all([...new Set(models.map(model => model.provider))].map(async (provider) => {
            try {
                const ids = await this.deps.listed(provider);
                if (ids !== undefined)
                    catalogs.set(provider, ids);
            }
            catch (error) {
                this.deps.warn(`model catalog ${provider}: ${String(error)}`);
            }
        }));
        // A directory or selection change during discovery queued a fresh pass.
        if (this.pending || this.deps.notes() === undefined)
            return [];
        const active = models.filter(entry => catalogs.get(entry.provider)?.has(entry.model));
        const live = new Set(active.map(keyOf));
        const unknown = new Set(models.filter(entry => !catalogs.has(entry.provider)).map(keyOf));
        const tracked = new Set([
            ...notes.map(note => note.model), ...Object.keys(state.fingerprints), ...Object.keys(state.failed),
            ...Object.keys(state.inactiveSince), ...(state.running?.models.map(entry => entry.model) ?? []),
        ]);
        const expired = [];
        let changed = false;
        const now = this.deps.now();
        for (const key of tracked) {
            if (unknown.has(key))
                continue;
            const since = state.inactiveSince[key];
            if (live.has(key)) {
                if (since !== undefined) {
                    delete state.inactiveSince[key];
                    changed = true;
                }
            }
            else if (!Number.isFinite(since) || since > now) {
                state.inactiveSince[key] = now;
                changed = true;
            }
            else if (now - since >= RETENTION_MS) {
                expired.push(key);
            }
        }
        if (changed)
            this.save();
        if (expired.length > 0) {
            this.deps.removeNotes(expired);
            for (const key of expired) {
                delete state.inactiveSince[key];
                delete state.fingerprints[key];
                delete state.failed[key];
            }
            this.save();
        }
        return active;
    }
    /** The active models due now, each with why, and the descriptions read on the way. */
    async due(models, notes) {
        const state = this.load();
        const now = this.deps.now();
        const byModel = new Map(notes.map(note => [note.model, note]));
        const due = [];
        let changed = false;
        for (const model of models) {
            const key = keyOf(model);
            if ((state.failed[key] ?? 0) > now - RETRY_MS)
                continue;
            const fingerprint = await this.deps.fingerprint(model);
            if (this.pending)
                return [];
            if (fingerprint === undefined)
                continue;
            const note = byModel.get(key);
            const known = state.fingerprints[key];
            if (note === undefined) {
                due.push({ model, reason: 'new', fingerprint });
                continue;
            }
            if (known === undefined) {
                // Seen with a note for the first time: what it is now is what the note describes.
                state.fingerprints[key] = fingerprint;
                changed = true;
            }
            else if (fingerprint !== known) {
                due.push({ model, reason: 'changed', fingerprint });
                continue;
            }
            if (Date.parse(`${note.checked}T00:00:00Z`) < now - STALE_DAYS * DAY_MS)
                due.push({ model, reason: 'stale', fingerprint });
        }
        if (changed)
            this.save();
        return due;
    }
    async run() {
        const state = this.load();
        const notes = this.deps.notes();
        if (notes === undefined)
            return;
        const active = await this.reconcile(notes);
        if (this.pending)
            return;
        const now = this.deps.now();
        const running = state.running;
        if (running !== undefined) {
            if (running.startedAt > now - RUN_LIMIT_MS)
                return;
            this.deps.warn(`model research: worker ${running.worker} was lost; trying again in a day`);
            for (const { model } of running.models) {
                if (active.some(entry => keyOf(entry) === model))
                    state.failed[model] = now;
            }
            delete state.running;
            this.save();
        }
        if (active.length === 0)
            return;
        const candidates = await this.due(active, notes);
        if (candidates.length === 0 || this.pending || this.deps.notes() === undefined)
            return;
        // The notes table is shared, but a research worker can only record models
        // that its own assistant allows. Batch by owner, preferring the last used.
        const owners = this.deps.owners?.() ?? [{ id: state.lastAssistant, models: active }];
        const available = new Set(active.map(keyOf));
        for (const owner of [...owners].sort((a, b) => Number(b.id === state.lastAssistant) - Number(a.id === state.lastAssistant))) {
            const allowed = owner.models.map(keyOf).filter(key => available.has(key));
            const offPeak = this.deps.offPeak(now, owner.id);
            const due = candidates.filter(entry => allowed.includes(keyOf(entry.model)) && (offPeak || entry.reason !== 'stale'));
            if (due.length === 0)
                continue;
            const models = due.map(entry => entry.model);
            const worker = await this.deps.start(owner.id, {
                description: 'Research worker models',
                prompt: researchPrompt(models),
                inheritModel: true,
            }, models.map(keyOf));
            if (worker === undefined)
                return;
            state.running = {
                worker,
                models: due.map(entry => (entry.fingerprint === undefined ? { model: keyOf(entry.model) } : { model: keyOf(entry.model), fingerprint: entry.fingerprint })),
                startedAt: now,
            };
            this.save();
            return;
        }
    }
    load() {
        if (this.state !== undefined)
            return this.state;
        let state = { fingerprints: {}, failed: {}, inactiveSince: {} };
        // No file yet, or a damaged one: start afresh.
        const value = readJson(this.deps.file);
        if (value?.version === 1) {
            state = {
                fingerprints: { ...value.fingerprints },
                failed: { ...value.failed },
                inactiveSince: { ...value.inactiveSince },
                ...(typeof value.lastAssistant === 'string' ? { lastAssistant: value.lastAssistant } : {}),
                ...(value.running !== undefined && value.running !== null && typeof value.running.worker === 'string' && Array.isArray(value.running.models) ? { running: value.running } : {}),
            };
        }
        this.state = state;
        return state;
    }
    save() {
        try {
            writeJson(this.deps.file, { version: 1, ...this.state });
        }
        catch (error) {
            this.deps.warn(`model research: could not save its state: ${String(error)}`);
        }
    }
}
/**
 * How the host describes a model, to see it change.
 * @param info - the host's model info.
 * @returns a short text that changes when the name, context window, or efforts do.
 */
export function fingerprintOf(info) {
    return JSON.stringify([info.name ?? '', info.context?.contextWindow ?? 0, (info.reasoning?.efforts ?? []).map(effort => effort.id)]);
}
