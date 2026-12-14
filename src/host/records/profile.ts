/**
 * The profile (`profile.md`): what the assistant should always know about its
 * user, one line per field, read in full on every turn and therefore
 * held to a length limit. The model writes it for itself, so it is in English.
 * Its time zone line is what every time the host handles is converted with, and
 * its birthday line is the day the heartbeat brings the birthday greeting on.
 * @module dsh-assisstant/host/records/profile
 */

import { joinLines, lastIndexWhere, linesOf, oneLine } from './text.ts'

/** The fields of a profile, in file order. */
export const PROFILE_FIELDS = ['Time zone', 'Form of address', 'Birthday', 'Health and diet', 'Likes', 'Dislikes', 'Important dates', 'Routines and habits', 'Other'] as const

/** One field. */
export type ProfileField = (typeof PROFILE_FIELDS)[number]

/** @returns a new profile. */
function template(): string {
  return `# Profile\n\n${PROFILE_FIELDS.map(field => `- ${field}:`).join('\n')}\n`
}

/** The field every time the host handles comes from. */
export const ZONE_FIELD: ProfileField = 'Time zone'

/** The field the birthday greeting goes by. */
export const BIRTHDAY_FIELD: ProfileField = 'Birthday'

/** A birthday: its month and day, and the year when it is known. */
export interface Birthday {
  readonly month: number
  readonly day: number
  readonly year?: number
}

/**
 * Read a birthday as the model gives it: `MM-DD`, or `YYYY-MM-DD` when the year
 * is known (one-digit months and days are taken too). 29 February is a
 * birthday without a year, and in a leap year with one.
 * @param value - the text.
 * @param thisYear - the year now; a birthday after it is not one yet.
 * @returns the birthday, or undefined when the text is not a real date.
 */
export function parseBirthday(value: string, thisYear = new Date().getUTCFullYear()): Birthday | undefined {
  const match = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/u.exec(value.trim())
  if (match === null) return undefined
  const year = match[1] === undefined ? undefined : Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year !== undefined && (year < 1900 || year > thisYear)) return undefined
  // A year without 29 February checks the day against itself; no year allows it (2000 is a leap year).
  const check = new Date(Date.UTC(year ?? 2000, month - 1, day))
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return undefined
  return { month, day, ...year === undefined ? {} : { year } }
}

/** @returns the birthday as the profile stores it: `MM-DD`, or `YYYY-MM-DD`. */
export function birthdayText(birthday: Birthday): string {
  const date = `${String(birthday.month).padStart(2, '0')}-${String(birthday.day).padStart(2, '0')}`
  return birthday.year === undefined ? date : `${birthday.year}-${date}`
}

/** @returns a profile field's value, undefined when it is absent or empty. */
export function profileField(text: string | undefined, field: ProfileField): string | undefined {
  const prefix = `- ${field}:`
  const line = linesOf(text ?? '').find(entry => entry.trim().startsWith(prefix))
  const value = line?.trim().slice(prefix.length).trim()
  return value === undefined || value === '' ? undefined : value
}

/**
 * Whether a birthday falls on a local date, and the age it brings: 29 February
 * falls on 28 February in a year without it.
 * @param birthday - the birthday.
 * @param iso - the local date, `YYYY-MM-DD`.
 * @returns the age turned that day (undefined without a year), or false when it is not the birthday.
 */
export function birthdayOn(birthday: Birthday, iso: string): { age?: number } | false {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1
  const on = birthday.month === 2 && birthday.day === 29 && !leap
    ? month === 2 && day === 28
    : month === birthday.month && day === birthday.day
  if (!on) return false
  return birthday.year === undefined || birthday.year >= year ? {} : { age: year - birthday.year }
}

/**
 * Add to a field or replace it.
 * @param text - the file, undefined when absent.
 * @param field - the field.
 * @param value - the fact, or the whole new line when replacing.
 * @param mode - `add` keeps what is there; `replace` overwrites it (an empty value clears it).
 * @returns the new text.
 */
export function setProfileField(text: string | undefined, field: ProfileField, value: string, mode: 'add' | 'replace'): string {
  const lines = linesOf(text ?? template())
  const prefix = `- ${field}:`
  const fact = oneLine(value)
  const index = lines.findIndex(line => line.trim().startsWith(prefix))
  if (index < 0) {
    const last = lastIndexWhere(lines, line => line.trim().startsWith('- '))
    lines.splice(last < 0 ? lines.length : last + 1, 0, `${prefix} ${fact}`.trimEnd())
    return joinLines(lines)
  }
  const current = (lines[index] as string).trim().slice(prefix.length).trim()
  const merged = mode === 'replace' || current === ''
    ? fact
    : current.split('; ').includes(fact) || fact === '' ? current : `${current}; ${fact}`
  lines[index] = `${prefix} ${merged}`.trimEnd()
  return joinLines(lines)
}
