/**
 * The host has the worker models looked up by itself (the user's request,
 * 2026-12-11), instead of asking the assistant to start the research beside
 * other work: a ticked model with no note in complete-subagent's notes table, a
 * note more than 90 days old, or a model the host now describes differently
 * (another name, context window, or set of reasoning efforts) gets one worker,
 * with no folder, that searches the web and records each model with
 * `model_notes_set` itself.
 *
 * - New and changed models are looked up at once; models whose notes only grew
 *   old wait for DeepSeek's off-peak hours, like other work that can wait.
 * - One research worker runs at a time; a model whose research failed waits a
 *   day before the next try. The first time it runs, the models that already
 *   have notes have their description written down, not researched.
 * - The worker belongs to the assistant used last and is filed on its task
 *   board, where the host keeps its status like any other; its report goes to
 *   no one (the settings row drops the notice), so the assistant is never woken
 *   for it.
 * @module dsh-assisstant/host/model-research
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
/** How old a note may grow before the model is looked up again. */
export const STALE_DAYS = 90;
const DAY_MS = 86_400_000;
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
        'This is background work no one is waiting for: nothing goes to the user, you write no file, and you ask no one anything.',
        'Your report: `Status: done` when every model is recorded, `Status: failed` with an `Error:` line when one could not be, and one line on what you recorded.',
    ].join('\n');
}
/** Has the worker models looked up when their notes are missing, old, or describe another model. */
export class ModelResearch {
    deps;
    busy = false;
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
        return true;
    }
    /** Look at the models now and start the research when it is due; never throws. */
    async check() {
        if (this.busy)
            return;
        this.busy = true;
        try {
            await this.run();
        }
        catch (error) {
            this.deps.warn(`model research: ${String(error)}`);
        }
        finally {
            this.busy = false;
        }
    }
    /** The models due now, each with why, and the descriptions read on the way. */
    async due() {
        const state = this.load();
        const notes = this.deps.notes();
        if (notes === undefined)
            return [];
        const now = this.deps.now();
        const byModel = new Map(notes.map(note => [note.model, note]));
        const due = [];
        let changed = false;
        for (const model of this.deps.models()) {
            const key = keyOf(model);
            if ((state.failed[key] ?? 0) > now - RETRY_MS)
                continue;
            const fingerprint = await this.deps.fingerprint(model);
            const print = fingerprint === undefined ? {} : { fingerprint };
            const note = byModel.get(key);
            const known = state.fingerprints[key];
            if (note === undefined) {
                due.push({ model, reason: 'new', ...print });
                continue;
            }
            if (known === undefined) {
                // Seen with a note for the first time: what it is now is what the note describes.
                if (fingerprint !== undefined) {
                    state.fingerprints[key] = fingerprint;
                    changed = true;
                }
            }
            else if (fingerprint !== undefined && fingerprint !== known) {
                due.push({ model, reason: 'changed', fingerprint });
                continue;
            }
            if (Date.parse(`${note.checked}T00:00:00Z`) < now - STALE_DAYS * DAY_MS)
                due.push({ model, reason: 'stale', ...print });
        }
        if (changed)
            this.save();
        return due;
    }
    async run() {
        const state = this.load();
        const now = this.deps.now();
        const running = state.running;
        if (running !== undefined) {
            if (running.startedAt > now - RUN_LIMIT_MS)
                return;
            this.deps.warn(`model research: worker ${running.worker} was lost; trying again in a day`);
            for (const { model } of running.models)
                state.failed[model] = now;
            delete state.running;
            this.save();
        }
        const due = await this.due();
        if (due.length === 0)
            return;
        // Old notes are work that can wait; a model with none, or one that changed, is not.
        if (due.every(entry => entry.reason === 'stale') && !this.deps.offPeak(now))
            return;
        const models = due.map(entry => entry.model);
        const keys = models.map(keyOf);
        const worker = await this.deps.start(state.lastAssistant, { description: 'Research worker models', prompt: researchPrompt(models) }, keys);
        if (worker === undefined)
            return;
        state.running = {
            worker,
            models: due.map(entry => (entry.fingerprint === undefined ? { model: keyOf(entry.model) } : { model: keyOf(entry.model), fingerprint: entry.fingerprint })),
            startedAt: now,
        };
        this.save();
    }
    load() {
        if (this.state !== undefined)
            return this.state;
        let state = { fingerprints: {}, failed: {} };
        try {
            const value = JSON.parse(readFileSync(this.deps.file, 'utf8'));
            if (value.version === 1) {
                state = {
                    fingerprints: { ...value.fingerprints },
                    failed: { ...value.failed },
                    ...(typeof value.lastAssistant === 'string' ? { lastAssistant: value.lastAssistant } : {}),
                    ...(value.running !== undefined && typeof value.running.worker === 'string' && Array.isArray(value.running.models) ? { running: value.running } : {}),
                };
            }
        }
        catch {
            // No file yet, or a damaged one: start afresh.
        }
        this.state = state;
        return state;
    }
    save() {
        try {
            mkdirSync(dirname(this.deps.file), { recursive: true });
            const temp = `${this.deps.file}.${process.pid}.tmp`;
            writeFileSync(temp, `${JSON.stringify({ version: 1, ...this.state }, null, 2)}\n`);
            renameSync(temp, this.deps.file);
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
