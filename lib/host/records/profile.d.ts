/**
 * The profile (`profile.md`): what the assistant should always know about its
 * user, one line per field, read in full on every turn and therefore
 * held to a length limit. The model writes it for itself, so it is in English.
 * Its time zone line is what every time the host handles is converted with, and
 * its birthday line holds one date, in one form.
 * @module dsh-assisstant/host/records/profile
 */
/** The fields of a profile, in file order. */
export declare const PROFILE_FIELDS: readonly ["Time zone", "Form of address", "Birthday", "Health and diet", "Likes", "Dislikes", "Important dates", "Routines and habits", "Other"];
/** One field. */
export type ProfileField = (typeof PROFILE_FIELDS)[number];
/** The field every time the host handles comes from. */
export declare const ZONE_FIELD: ProfileField;
/** The field the user's birthday goes in, as one date. */
export declare const BIRTHDAY_FIELD: ProfileField;
/** A birthday: its month and day, and the year when it is known. */
export interface Birthday {
    readonly month: number;
    readonly day: number;
    readonly year?: number;
}
/**
 * Read a birthday as the model gives it: `MM-DD`, or `YYYY-MM-DD` when the year
 * is known (one-digit months and days are taken too). 29 February is a
 * birthday without a year, and in a leap year with one.
 * @param value - the text.
 * @param thisYear - the year now; a birthday after it is not one yet.
 * @returns the birthday, or undefined when the text is not a real date.
 */
export declare function parseBirthday(value: string, thisYear?: number): Birthday | undefined;
/** @returns the birthday as the profile stores it: `MM-DD`, or `YYYY-MM-DD`. */
export declare function birthdayText(birthday: Birthday): string;
/**
 * Add to a field or replace it.
 * @param text - the file, undefined when absent.
 * @param field - the field.
 * @param value - the fact, or the whole new line when replacing.
 * @param mode - `add` keeps what is there; `replace` overwrites it (an empty value clears it).
 * @returns the new text.
 */
export declare function setProfileField(text: string | undefined, field: ProfileField, value: string, mode: 'add' | 'replace'): string;
