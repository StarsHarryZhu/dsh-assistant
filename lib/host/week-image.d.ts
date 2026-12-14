/**
 * The coming week of the user's schedule as a picture (the user's request,
 * 2026-12-11), for the assistant to send them: the week layout drawn as a
 * square SVG and turned into a PNG by macOS's own Quick Look (`qlmanage`), since
 * the host runs as Node and has no browser to draw with. Reminders are not drawn.
 * @module dsh-assisstant/host/week-image
 */
import type { WeekLayout } from '../shared/week-layout.ts';
/** How many days a picture stays in the assistant folder's `temp/`. */
export declare const TEMP_DAYS = 7;
/** The picture's side, in pixels. Quick Look draws a square SVG at exactly this size. */
export declare const IMAGE_SIZE = 1200;
/**
 * Draw the week.
 * @param layout - the week, from today.
 * @param heading - the title line, in the user's language.
 * @returns the SVG's text.
 */
export declare function weekSvg(layout: WeekLayout, heading: string): string;
/**
 * Turn the SVG into a PNG with Quick Look.
 * @param svg - a square SVG of {@link IMAGE_SIZE}.
 * @param out - where the PNG goes; its folder is created.
 */
export declare function renderPng(svg: string, out: string): Promise<void>;
