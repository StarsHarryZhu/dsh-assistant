/** Queue a reminder once per requested channel, independently of the other channel's availability. */
import { isDeepStrictEqual } from 'node:util'
import { CALENDAR_FILE } from '../shared/files.ts'
import { markSentItems, scheduleForChange } from './records/calendar.ts'
import type { DueReminder } from './records/calendar.ts'
import { workspaceStore } from './records/store.ts'
import { reminderNote } from './reminder-reply.ts'

/** No message bodies are persisted outside the workspace. */
export interface Receipt {
  app?: boolean
  chat?: true | 'disabled'
  retryAt: number
  attemptedAt: number
  /** Absolute reminders have no event deadline. Repeated failures must not extend their lifetime. */
  expiresAt?: number
}

export interface Delivery {
  readonly receipts: Record<string, Receipt>
  checkpoint(): void
}

interface Channels {
  app(text: string): Promise<void>
  /** Binding time, zero for an older binding, absent for an explicitly disabled or unbound account. */
  boundAt?: number
  chat(text: string): void
  warn(message: string): void
  now(): number
}

/** A successful handoff means the host or the bound robot accepted the message. */
export async function deliverReminders(cwd: string, due: readonly DueReminder[], delivery: Delivery, channels: Channels): Promise<string[]> {
  const { receipts, checkpoint } = delivery
  const chat = due.filter(({ reminder, key }) => {
    const receipt = receipts[key]
    if (!reminder.wechat || receipt.chat) return false
    if (channels.boundAt !== undefined && channels.boundAt <= receipt.attemptedAt) return true
    receipt.chat = 'disabled'
    channels.warn('Kept the reminder in the app because WeChat was disabled, unbound or bound again.')
    return false
  })
  if (chat.length) {
    try {
      channels.chat(chat.map(entry => entry.reminder.text).join('\n\n'))
      for (const entry of chat) receipts[entry.key].chat = true
      checkpoint()
    } catch (error) {
      channels.warn(`Could not queue the WeChat reminder: ${String(error)}`)
    }
  }

  const app = due.filter(entry => !receipts[entry.key].app)
  if (app.length) {
    try {
      await channels.app(reminderNote(app.map(entry => entry.reminder.text.replace(/<\/?keep>/gu, ''))))
      for (const entry of app) receipts[entry.key].app = true
      checkpoint()
    } catch (error) {
      channels.warn(`Could not queue the app reminder: ${String(error)}`)
    }
  }

  // The user may have edited or removed a reminder while the host resolved the session.
  const accepted = due.filter(({ reminder, key }) => receipts[key].app && (!reminder.wechat || receipts[key].chat))
  const keys = accepted.map(entry => entry.key)
  const once = accepted.filter(entry => entry.item.repeat === undefined)
  if (!once.length) return keys
  const store = workspaceStore(cwd)
  const text = store.readForChange(CALENDAR_FILE)
  const current = scheduleForChange(text)
  const queued = new Map(once.map(entry => [entry.reminder.id, entry]))
  const ids = new Set<string>()
  for (const item of current) {
    for (const reminder of item.reminders) {
      const entry = queued.get(reminder.id)
      if (entry && entry.item.id === item.id && entry.item.start === item.start && isDeepStrictEqual(entry.reminder, reminder)) ids.add(reminder.id)
    }
  }
  const marked = markSentItems(current, ids, channels.now())
  if (marked !== undefined) store.write(CALENDAR_FILE, marked)
  return keys
}
