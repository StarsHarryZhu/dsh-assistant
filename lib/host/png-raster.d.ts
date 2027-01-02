/**
 * Platform-independent 2D RGBA rasterizer, TrueType (`.ttf`/`.ttc`) glyph
 * renderer, and PNG encoder built solely on Node built-ins (`node:fs`,
 * `node:path`, `node:zlib`).
 *
 * Decouples schedule picture rendering from macOS Quick Look (`qlmanage`) so
 * `schedule_image` works identically on macOS, Windows, and Linux without
 * external runtime dependencies or browser subprocesses.
 * @module dsh-assisstant/host/png-raster
 */
/** Parsed RGBA colour (channels 0..255). */
export interface Rgba {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly a: number;
}
/** One contour segment in font design units. */
type Segment = {
    readonly kind: 'line';
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
} | {
    readonly kind: 'quad';
    readonly x0: number;
    readonly y0: number;
    readonly cx: number;
    readonly cy: number;
    readonly x1: number;
    readonly y1: number;
};
/** Parsed TrueType glyph outline cached per glyph id. */
interface GlyphOutline {
    readonly advanceWidth: number;
    readonly segments: readonly Segment[];
}
/** A parsed TrueType (`glyf`) font face from a `.ttf` or `.ttc` file. */
export declare class TrueTypeFace {
    readonly unitsPerEm: number;
    private readonly buf;
    private readonly indexToLocFormat;
    private readonly numGlyphs;
    private readonly numberOfHMetrics;
    private readonly hmtxOffset;
    private readonly locaOffset;
    private readonly glyfOffset;
    private readonly cmapSubtable;
    private readonly glyphIds;
    private readonly outlines;
    private constructor();
    /** Parse a TrueType face from raw bytes, or return undefined when unsupported (e.g. CFF-only OTF). */
    static fromBuffer(buf: Buffer, preferredFace?: number): TrueTypeFace | undefined;
    private static parseAt;
    /** Map a Unicode code point to its glyph index (0 = missing/.notdef). */
    glyphIndex(codePoint: number): number;
    /** Return advance width and contour segments in font design units for `gid`. */
    outline(gid: number): GlyphOutline;
    private advanceOf;
    private glyphSlice;
    private decodeGlyph;
    private decodeSimple;
    private decodeComposite;
}
/** Cached system font chains (regular and bold). */
export interface FontChain {
    readonly regular: readonly TrueTypeFace[];
    readonly bold: readonly TrueTypeFace[];
}
/** Load one TrueType face from disk, caching the parsed handle. */
export declare function loadTrueTypeFont(path: string, preferredFace?: number): TrueTypeFace | undefined;
/** Platform-specific TrueType CJK + Latin system font candidates (regular and bold). */
export declare function systemFontCandidates(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): {
    readonly regular: readonly string[];
    readonly bold: readonly string[];
};
/** Load up to two distinct system TrueType faces per weight (primary CJK + fallback). */
export declare function loadSystemFonts(): FontChain;
/** Parse `#rgb`, `#rrggbb`, or `#rrggbbaa`. */
export declare function parseColor(value: string): Rgba;
/** In-memory 2D RGBA pixel surface with anti-aliased primitives, TrueType text, and PNG export. */
export declare class Canvas2D {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array;
    private readonly fonts;
    constructor(width: number, height: number, fonts?: FontChain);
    /** Blend one pixel at `(x, y)` using source-over alpha compositing. */
    private blendPixel;
    /** Fill an axis-aligned rectangle with optional rounded corners (`rx`) and opacity. */
    fillRoundRect(x: number, y: number, w: number, h: number, rx: number, color: Rgba, opacity?: number): void;
    /** Draw a horizontal, vertical, or arbitrary stroke line. */
    drawLine(x1: number, y1: number, x2: number, y2: number, strokeWidth: number, color: Rgba, opacity?: number): void;
    /** Measure one string width in pixels at `fontSize`. */
    measureText(text: string, fontSize: number, bold?: boolean): number;
    /** Render one single-line string anchored at `(x, baselineY)`. */
    drawText(text: string, x: number, baselineY: number, fontSize: number, color: Rgba, options?: {
        readonly anchor?: 'start' | 'middle' | 'end';
        readonly bold?: boolean;
        readonly opacity?: number;
    }): void;
    private resolveGlyph;
    private rasterizeSegments;
    /** Fallback 5x7 pixel glyph when no system TrueType font covers `char`. */
    private drawFallbackChar;
    /** Encode the RGBA surface as a standard 8-bit RGBA PNG buffer. */
    encodePng(): Buffer;
}
export {};
