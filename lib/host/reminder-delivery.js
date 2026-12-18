/** Queue a reminder once per requested channel, independently of the other channel's availability. */
import { isDeepStrictEqual } from 'node:util';
import { CALENDAR_FILE } from "../shared/files.js";
import { markSentItems, scheduleForChange } from "./records/calendar.js";
import { workspaceStore } from "./records/store.js";
import { reminderNote } from "./reminder-reply.js";
/** A successful handoff means the host or the bound robot accepted the message. */
export async function deliverReminders(cwd, due, delivery, channels) {
    const { receipts, checkpoint } = delivery;
    const chat = due.filter(({ reminder, key }) => {
        const receipt = receipts[key];
        if (!reminder.wechat || receipt.chat)
            return false;
        if (channels.boundAt !== undefined && channels.boundAt <= receipt.attemptedAt)
            return true;
        receipt.chat = 'disabled';
        channels.warn('Kept the reminder in the app because WeChat was disabled, unbound or bound again.');
        return false;
    });
    if (chat.length) {
        try {
            channels.chat(chat.map(entry => entry.reminder.text).join('\n\n'));
            for (const entry of chat)
                receipts[entry.key].chat = true;
            checkpoint();
        }
        catch (error) {
            channels.warn(`Could not queue the WeChat reminder: ${String(error)}`);
        }
    }
    const app = due.filter(entry => !receipts[entry.key].app);
    if (app.length) {
        try {
            await channels.app(reminderNote(app.map(entry => entry.reminder.text.replace(/<\/?keep>/gu, ''))));
            for (const entry of app)
                receipts[entry.key].app = true;
            checkpoint();
        }
        catch (error) {
            channels.warn(`Could not queue the app reminder: ${String(error)}`);
        }
    }
    // The user may have edited or removed a reminder while the host resolved the session.
    const accepted = due.filter(({ reminder, key }) => receipts[key].app && (!reminder.wechat || receipts[key].chat));
    const keys = accepted.map(entry => entry.key);
    const once = accepted.filter(entry => entry.item.repeat === undefined);
    if (!once.length)
        return keys;
    const store = workspaceStore(cwd);
    const text = store.readForChange(CALENDAR_FILE);
    const current = scheduleForChange(text);
    const queued = new Map(once.map(entry => [entry.reminder.id, entry]));
    const ids = new Set();
    for (const item of current) {
        for (const reminder of item.reminders) {
            const entry = queued.get(reminder.id);
            if (entry && entry.item.id === item.id && entry.item.start === item.start && isDeepStrictEqual(entry.reminder, reminder))
                ids.add(reminder.id);
        }
    }
    const marked = markSentItems(current, ids, channels.now());
    if (marked !== undefined)
        store.write(CALENDAR_FILE, marked);
    return keys;
}
