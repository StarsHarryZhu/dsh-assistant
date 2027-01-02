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
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
/** A parsed TrueType (`glyf`) font face from a `.ttf` or `.ttc` file. */
export class TrueTypeFace {
    unitsPerEm;
    buf;
    indexToLocFormat;
    numGlyphs;
    numberOfHMetrics;
    hmtxOffset;
    locaOffset;
    glyfOffset;
    cmapSubtable;
    glyphIds = new Map();
    outlines = new Map();
    constructor(buf, unitsPerEm, indexToLocFormat, numGlyphs, numberOfHMetrics, hmtxOffset, locaOffset, glyfOffset, cmapSubtable) {
        this.buf = buf;
        this.unitsPerEm = unitsPerEm;
        this.indexToLocFormat = indexToLocFormat;
        this.numGlyphs = numGlyphs;
        this.numberOfHMetrics = numberOfHMetrics;
        this.hmtxOffset = hmtxOffset;
        this.locaOffset = locaOffset;
        this.glyfOffset = glyfOffset;
        this.cmapSubtable = cmapSubtable;
    }
    /** Parse a TrueType face from raw bytes, or return undefined when unsupported (e.g. CFF-only OTF). */
    static fromBuffer(buf, preferredFace) {
        if (buf.length < 12)
            return undefined;
        const offsets = sfntOffsets(buf);
        if (offsets.length === 0)
            return undefined;
        const order = preferredFace !== undefined && preferredFace >= 0 && preferredFace < offsets.length
            ? [offsets[preferredFace]]
            : orderFaces(buf, offsets);
        for (const sfntOffset of order) {
            const face = TrueTypeFace.parseAt(buf, sfntOffset);
            if (face !== undefined)
                return face;
        }
        return undefined;
    }
    static parseAt(buf, sfntOffset) {
        if (sfntOffset + 12 > buf.length)
            return undefined;
        const tag = buf.readUInt32BE(sfntOffset);
        // TrueType sfnt version: 0x00010000 or "true" (0x74727565). Skip CFF "OTTO".
        if (tag !== 0x00010000 && tag !== 0x74727565)
            return undefined;
        const tables = readTables(buf, sfntOffset);
        const head = tables.get('head');
        const maxp = tables.get('maxp');
        const hhea = tables.get('hhea');
        const hmtx = tables.get('hmtx');
        const cmap = tables.get('cmap');
        const loca = tables.get('loca');
        const glyf = tables.get('glyf');
        if (!head || !maxp || !hhea || !hmtx || !cmap || !loca || !glyf)
            return undefined;
        if (head.offset + 54 > buf.length || maxp.offset + 6 > buf.length || hhea.offset + 36 > buf.length)
            return undefined;
        const unitsPerEm = buf.readUInt16BE(head.offset + 18);
        const indexToLocFormat = buf.readInt16BE(head.offset + 50);
        const numGlyphs = buf.readUInt16BE(maxp.offset + 4);
        const numberOfHMetrics = buf.readUInt16BE(hhea.offset + 34);
        if (unitsPerEm === 0 || numGlyphs === 0 || numberOfHMetrics === 0)
            return undefined;
        const subtable = pickCmapSubtable(buf, cmap.offset);
        if (subtable === undefined)
            return undefined;
        return new TrueTypeFace(buf, unitsPerEm, indexToLocFormat, numGlyphs, numberOfHMetrics, hmtx.offset, loca.offset, glyf.offset, subtable);
    }
    /** Map a Unicode code point to its glyph index (0 = missing/.notdef). */
    glyphIndex(codePoint) {
        const cached = this.glyphIds.get(codePoint);
        if (cached !== undefined)
            return cached;
        const gid = this.cmapSubtable.format === 12
            ? lookupFormat12(this.buf, this.cmapSubtable.offset, codePoint)
            : lookupFormat4(this.buf, this.cmapSubtable.offset, codePoint);
        const valid = gid < this.numGlyphs ? gid : 0;
        this.glyphIds.set(codePoint, valid);
        return valid;
    }
    /** Return advance width and contour segments in font design units for `gid`. */
    outline(gid) {
        const cached = this.outlines.get(gid);
        if (cached !== undefined)
            return cached;
        const advanceWidth = this.advanceOf(gid);
        const segments = this.decodeGlyph(gid, 0);
        const outline = { advanceWidth, segments };
        this.outlines.set(gid, outline);
        return outline;
    }
    advanceOf(gid) {
        const index = gid < this.numberOfHMetrics ? gid : this.numberOfHMetrics - 1;
        const offset = this.hmtxOffset + index * 4;
        return offset + 2 <= this.buf.length ? this.buf.readUInt16BE(offset) : this.unitsPerEm;
    }
    glyphSlice(gid) {
        if (gid < 0 || gid >= this.numGlyphs)
            return undefined;
        if (this.indexToLocFormat === 0) {
            const pos = this.locaOffset + gid * 2;
            if (pos + 4 > this.buf.length)
                return undefined;
            return { start: this.buf.readUInt16BE(pos) * 2, end: this.buf.readUInt16BE(pos + 2) * 2 };
        }
        const pos = this.locaOffset + gid * 4;
        if (pos + 8 > this.buf.length)
            return undefined;
        return { start: this.buf.readUInt32BE(pos), end: this.buf.readUInt32BE(pos + 4) };
    }
    decodeGlyph(gid, depth) {
        if (depth > 8)
            return [];
        const slice = this.glyphSlice(gid);
        if (slice === undefined || slice.end <= slice.start)
            return [];
        const off = this.glyfOffset + slice.start;
        const limit = this.glyfOffset + slice.end;
        if (off + 10 > this.buf.length || limit > this.buf.length)
            return [];
        const numberOfContours = this.buf.readInt16BE(off);
        if (numberOfContours > 0)
            return this.decodeSimple(off, limit, numberOfContours);
        if (numberOfContours < 0)
            return this.decodeComposite(off + 10, limit, depth);
        return [];
    }
    decodeSimple(off, limit, numberOfContours) {
        const endPts = [];
        let pos = off + 10;
        if (pos + numberOfContours * 2 + 2 > limit)
            return [];
        for (let i = 0; i < numberOfContours; i += 1) {
            endPts.push(this.buf.readUInt16BE(pos));
            pos += 2;
        }
        const lastEnd = endPts[endPts.length - 1];
        if (lastEnd === undefined)
            return [];
        const numPoints = lastEnd + 1;
        const instructionLength = this.buf.readUInt16BE(pos);
        pos += 2 + instructionLength;
        if (pos > limit)
            return [];
        const flags = new Uint8Array(numPoints);
        let fi = 0;
        while (fi < numPoints && pos < limit) {
            const flag = this.buf[pos];
            pos += 1;
            flags[fi] = flag;
            fi += 1;
            if ((flag & 0x08) !== 0 && pos < limit) {
                const repeat = this.buf[pos];
                pos += 1;
                for (let r = 0; r < repeat && fi < numPoints; r += 1) {
                    flags[fi] = flag;
                    fi += 1;
                }
            }
        }
        if (fi < numPoints)
            return [];
        const xs = new Int32Array(numPoints);
        let x = 0;
        for (let i = 0; i < numPoints; i += 1) {
            const flag = flags[i];
            if ((flag & 0x02) !== 0) {
                if (pos >= limit)
                    return [];
                const dx = this.buf[pos];
                pos += 1;
                x += (flag & 0x10) !== 0 ? dx : -dx;
            }
            else if ((flag & 0x10) === 0) {
                if (pos + 2 > limit)
                    return [];
                x += this.buf.readInt16BE(pos);
                pos += 2;
            }
            xs[i] = x;
        }
        const ys = new Int32Array(numPoints);
        let y = 0;
        for (let i = 0; i < numPoints; i += 1) {
            const flag = flags[i];
            if ((flag & 0x04) !== 0) {
                if (pos >= limit)
                    return [];
                const dy = this.buf[pos];
                pos += 1;
                y += (flag & 0x20) !== 0 ? dy : -dy;
            }
            else if ((flag & 0x20) === 0) {
                if (pos + 2 > limit)
                    return [];
                y += this.buf.readInt16BE(pos);
                pos += 2;
            }
            ys[i] = y;
        }
        const segments = [];
        let startPt = 0;
        for (const endPt of endPts) {
            const count = endPt - startPt + 1;
            if (count >= 2)
                buildContourSegments(xs, ys, flags, startPt, count, segments);
            startPt = endPt + 1;
        }
        return segments;
    }
    decodeComposite(startPos, limit, depth) {
        const segments = [];
        let pos = startPos;
        while (pos + 4 <= limit) {
            const flags = this.buf.readUInt16BE(pos);
            const childGid = this.buf.readUInt16BE(pos + 2);
            pos += 4;
            let arg1 = 0;
            let arg2 = 0;
            if ((flags & 0x0001) !== 0) {
                if (pos + 4 > limit)
                    break;
                arg1 = (flags & 0x0002) !== 0 ? this.buf.readInt16BE(pos) : this.buf.readUInt16BE(pos);
                arg2 = (flags & 0x0002) !== 0 ? this.buf.readInt16BE(pos + 2) : this.buf.readUInt16BE(pos + 2);
                pos += 4;
            }
            else {
                if (pos + 2 > limit)
                    break;
                arg1 = (flags & 0x0002) !== 0 ? this.buf.readInt8(pos) : this.buf.readUInt8(pos);
                arg2 = (flags & 0x0002) !== 0 ? this.buf.readInt8(pos + 1) : this.buf.readUInt8(pos + 1);
                pos += 2;
            }
            let a = 1;
            let b = 0;
            let c = 0;
            let d = 1;
            if ((flags & 0x0008) !== 0) {
                if (pos + 2 > limit)
                    break;
                a = d = this.buf.readInt16BE(pos) / 16384;
                pos += 2;
            }
            else if ((flags & 0x0040) !== 0) {
                if (pos + 4 > limit)
                    break;
                a = this.buf.readInt16BE(pos) / 16384;
                d = this.buf.readInt16BE(pos + 2) / 16384;
                pos += 4;
            }
            else if ((flags & 0x0080) !== 0) {
                if (pos + 8 > limit)
                    break;
                a = this.buf.readInt16BE(pos) / 16384;
                b = this.buf.readInt16BE(pos + 2) / 16384;
                c = this.buf.readInt16BE(pos + 4) / 16384;
                d = this.buf.readInt16BE(pos + 6) / 16384;
                pos += 8;
            }
            const dx = (flags & 0x0002) !== 0 ? arg1 : 0;
            const dy = (flags & 0x0002) !== 0 ? arg2 : 0;
            const tx = (px, py) => a * px + c * py + dx;
            const ty = (px, py) => b * px + d * py + dy;
            for (const seg of this.decodeGlyph(childGid, depth + 1)) {
                if (seg.kind === 'line') {
                    segments.push({ kind: 'line', x0: tx(seg.x0, seg.y0), y0: ty(seg.x0, seg.y0), x1: tx(seg.x1, seg.y1), y1: ty(seg.x1, seg.y1) });
                }
                else {
                    segments.push({
                        kind: 'quad',
                        x0: tx(seg.x0, seg.y0), y0: ty(seg.x0, seg.y0),
                        cx: tx(seg.cx, seg.cy), cy: ty(seg.cx, seg.cy),
                        x1: tx(seg.x1, seg.y1), y1: ty(seg.x1, seg.y1),
                    });
                }
            }
            if ((flags & 0x0020) === 0)
                break;
        }
        return segments;
    }
}
/** Convert one TrueType point ring into explicit line and quadratic Bezier segments. */
function buildContourSegments(xs, ys, flags, startPt, count, out) {
    const px = (i) => xs[startPt + ((i % count) + count) % count];
    const py = (i) => ys[startPt + ((i % count) + count) % count];
    const on = (i) => (flags[startPt + ((i % count) + count) % count] & 1) !== 0;
    let firstOn = -1;
    for (let i = 0; i < count; i += 1) {
        if (on(i)) {
            firstOn = i;
            break;
        }
    }
    let curX;
    let curY;
    let startIndex;
    if (firstOn >= 0) {
        curX = px(firstOn);
        curY = py(firstOn);
        startIndex = firstOn + 1;
    }
    else {
        curX = (px(count - 1) + px(0)) * 0.5;
        curY = (py(count - 1) + py(0)) * 0.5;
        startIndex = 0;
    }
    const startX = curX;
    const startY = curY;
    let step = 0;
    while (step < count) {
        const idx = startIndex + step;
        if (on(idx)) {
            const nx = px(idx);
            const ny = py(idx);
            if (nx !== curX || ny !== curY)
                out.push({ kind: 'line', x0: curX, y0: curY, x1: nx, y1: ny });
            curX = nx;
            curY = ny;
            step += 1;
        }
        else {
            const cx = px(idx);
            const cy = py(idx);
            if (step + 1 < count && on(idx + 1)) {
                const nx = px(idx + 1);
                const ny = py(idx + 1);
                out.push({ kind: 'quad', x0: curX, y0: curY, cx, cy, x1: nx, y1: ny });
                curX = nx;
                curY = ny;
                step += 2;
            }
            else if (step + 1 < count) {
                const mx = (cx + px(idx + 1)) * 0.5;
                const my = (cy + py(idx + 1)) * 0.5;
                out.push({ kind: 'quad', x0: curX, y0: curY, cx, cy, x1: mx, y1: my });
                curX = mx;
                curY = my;
                step += 1;
            }
            else {
                out.push({ kind: 'quad', x0: curX, y0: curY, cx, cy, x1: startX, y1: startY });
                curX = startX;
                curY = startY;
                step += 1;
            }
        }
    }
    if (curX !== startX || curY !== startY) {
        out.push({ kind: 'line', x0: curX, y0: curY, x1: startX, y1: startY });
    }
}
/** Read all SFNT face offsets from a `.ttf` (single) or `.ttc` (collection). */
function sfntOffsets(buf) {
    if (buf.toString('ascii', 0, 4) !== 'ttcf')
        return [0];
    if (buf.length < 12)
        return [];
    const count = buf.readUInt32BE(8);
    const offsets = [];
    for (let i = 0; i < count && 12 + (i + 1) * 4 <= buf.length; i += 1) {
        offsets.push(buf.readUInt32BE(12 + i * 4));
    }
    return offsets;
}
/** Order `.ttc` subfaces to prefer Simplified Chinese sans-serif faces over Traditional/JP/KR ones. */
function orderFaces(buf, offsets) {
    if (offsets.length <= 1)
        return [...offsets];
    const scored = offsets.map((offset, index) => ({ offset, index, score: scoreFaceName(readFaceName(buf, offset)) }));
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return scored.map(entry => entry.offset);
}
/** Prefer Simplified Chinese (`SC`, `簡`, `简`, `YaHei`, `SimHei`) in TTC collections. */
function scoreFaceName(name) {
    if (/\bSC\b|簡|简|GB|YaHei|SimHei|ZenHei|MicroHei/iu.test(name))
        return 2;
    if (/\bTC\b|繁|HK|JP|KR/iu.test(name))
        return -1;
    return 0;
}
/** Extract the full name (nameID 4) from one SFNT face, if present. */
function readFaceName(buf, sfntOffset) {
    const tables = readTables(buf, sfntOffset);
    const name = tables.get('name');
    if (!name || name.offset + 6 > buf.length)
        return '';
    const count = buf.readUInt16BE(name.offset + 2);
    const strBase = name.offset + buf.readUInt16BE(name.offset + 4);
    let fallback = '';
    for (let i = 0; i < count; i += 1) {
        const rec = name.offset + 6 + i * 12;
        if (rec + 12 > buf.length)
            break;
        const platform = buf.readUInt16BE(rec);
        const nameId = buf.readUInt16BE(rec + 6);
        const length = buf.readUInt16BE(rec + 8);
        const offset = buf.readUInt16BE(rec + 10);
        if (nameId !== 4 || strBase + offset + length > buf.length)
            continue;
        if (platform === 3 || platform === 0) {
            const slice = Buffer.from(buf.subarray(strBase + offset, strBase + offset + length));
            if (slice.length % 2 === 0)
                return slice.swap16().toString('utf16le');
        }
        else if (platform === 1 && fallback === '') {
            fallback = buf.toString('latin1', strBase + offset, strBase + offset + length);
        }
    }
    return fallback;
}
/** Read the SFNT table directory at `sfntOffset`. */
function readTables(buf, sfntOffset) {
    const map = new Map();
    if (sfntOffset + 12 > buf.length)
        return map;
    const numTables = buf.readUInt16BE(sfntOffset + 4);
    for (let i = 0; i < numTables; i += 1) {
        const entry = sfntOffset + 12 + i * 16;
        if (entry + 16 > buf.length)
            break;
        const tag = buf.toString('ascii', entry, entry + 4);
        const offset = buf.readUInt32BE(entry + 8);
        const length = buf.readUInt32BE(entry + 12);
        map.set(tag, { offset, length });
    }
    return map;
}
/** Choose the best Unicode `cmap` subtable: Format 12 (full Unicode) over Format 4 (BMP). */
function pickCmapSubtable(buf, cmapOffset) {
    if (cmapOffset + 4 > buf.length)
        return undefined;
    const numTables = buf.readUInt16BE(cmapOffset + 2);
    let best4;
    let best12;
    for (let i = 0; i < numTables; i += 1) {
        const rec = cmapOffset + 4 + i * 8;
        if (rec + 8 > buf.length)
            break;
        const platform = buf.readUInt16BE(rec);
        const encoding = buf.readUInt16BE(rec + 2);
        const sub = cmapOffset + buf.readUInt32BE(rec + 4);
        if (sub + 4 > buf.length)
            continue;
        const format = buf.readUInt16BE(sub);
        const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
        if (format === 12 && unicode)
            best12 = sub;
        else if (format === 4 && unicode && best4 === undefined)
            best4 = sub;
    }
    if (best12 !== undefined)
        return { format: 12, offset: best12 };
    if (best4 !== undefined)
        return { format: 4, offset: best4 };
    return undefined;
}
/** Binary search `cmap` format 12 (segmented coverage). */
function lookupFormat12(buf, sub, cp) {
    if (sub + 16 > buf.length)
        return 0;
    const groups = buf.readUInt32BE(sub + 12);
    let lo = 0;
    let hi = groups - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const off = sub + 16 + mid * 12;
        if (off + 12 > buf.length)
            return 0;
        const start = buf.readUInt32BE(off);
        const end = buf.readUInt32BE(off + 4);
        if (cp < start)
            hi = mid - 1;
        else if (cp > end)
            lo = mid + 1;
        else
            return buf.readUInt32BE(off + 8) + (cp - start);
    }
    return 0;
}
/** Binary search `cmap` format 4 (BMP segment mapping). */
function lookupFormat4(buf, sub, cp) {
    if (cp > 0xffff || sub + 14 > buf.length)
        return 0;
    const segCount = buf.readUInt16BE(sub + 6) >>> 1;
    const endCodeOff = sub + 14;
    const startCodeOff = endCodeOff + segCount * 2 + 2;
    const idDeltaOff = startCodeOff + segCount * 2;
    const idRangeOff = idDeltaOff + segCount * 2;
    if (idRangeOff + segCount * 2 > buf.length)
        return 0;
    let lo = 0;
    let hi = segCount - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const endCode = buf.readUInt16BE(endCodeOff + mid * 2);
        if (cp > endCode) {
            lo = mid + 1;
            continue;
        }
        const startCode = buf.readUInt16BE(startCodeOff + mid * 2);
        if (cp < startCode) {
            hi = mid - 1;
            continue;
        }
        const rangeOffset = buf.readUInt16BE(idRangeOff + mid * 2);
        const delta = buf.readInt16BE(idDeltaOff + mid * 2);
        if (rangeOffset === 0)
            return (cp + delta) & 0xffff;
        const addr = idRangeOff + mid * 2 + rangeOffset + (cp - startCode) * 2;
        if (addr + 2 > buf.length)
            return 0;
        const gid = buf.readUInt16BE(addr);
        return gid === 0 ? 0 : (gid + delta) & 0xffff;
    }
    return 0;
}
const faceCache = new Map();
let cachedSystemFonts;
/** Load one TrueType face from disk, caching the parsed handle. */
export function loadTrueTypeFont(path, preferredFace) {
    const key = `${path}#${preferredFace ?? 'auto'}`;
    const hit = faceCache.get(key);
    if (hit !== undefined)
        return hit ?? undefined;
    if (!existsSync(path)) {
        faceCache.set(key, null);
        return undefined;
    }
    try {
        const parsed = TrueTypeFace.fromBuffer(readFileSync(path), preferredFace) ?? null;
        faceCache.set(key, parsed);
        return parsed ?? undefined;
    }
    catch {
        faceCache.set(key, null);
        return undefined;
    }
}
/** Platform-specific TrueType CJK + Latin system font candidates (regular and bold). */
export function systemFontCandidates(platform = process.platform, env = process.env) {
    const customRegular = env.DSH_ASSISTANT_FONT ? [env.DSH_ASSISTANT_FONT] : [];
    const customBold = env.DSH_ASSISTANT_FONT_BOLD ? [env.DSH_ASSISTANT_FONT_BOLD] : customRegular;
    if (platform === 'darwin') {
        return {
            regular: [
                ...customRegular,
                '/System/Library/Fonts/STHeiti Light.ttc',
                '/System/Library/Fonts/STHeiti Medium.ttc',
                '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
                '/Library/Fonts/Arial Unicode.ttf',
                '/System/Library/Fonts/Supplemental/Songti.ttc',
                '/System/Library/Fonts/HelveticaNeue.ttc',
                '/System/Library/Fonts/Helvetica.ttc',
                '/System/Library/Fonts/SFNS.ttf',
            ],
            bold: [
                ...customBold,
                '/System/Library/Fonts/STHeiti Medium.ttc',
                '/System/Library/Fonts/STHeiti Light.ttc',
                '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
                '/Library/Fonts/Arial Unicode.ttf',
                '/System/Library/Fonts/Supplemental/Songti.ttc',
                '/System/Library/Fonts/HelveticaNeue.ttc',
                '/System/Library/Fonts/Helvetica.ttc',
            ],
        };
    }
    if (platform === 'win32') {
        const dir = join(env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows', 'Fonts');
        return {
            regular: [
                ...customRegular,
                join(dir, 'msyh.ttc'),
                join(dir, 'msyh.ttf'),
                join(dir, 'Deng.ttf'),
                join(dir, 'simhei.ttf'),
                join(dir, 'simsun.ttc'),
                join(dir, 'segoeui.ttf'),
                join(dir, 'arial.ttf'),
            ],
            bold: [
                ...customBold,
                join(dir, 'msyhbd.ttc'),
                join(dir, 'msyhbd.ttf'),
                join(dir, 'Dengb.ttf'),
                join(dir, 'simhei.ttf'),
                join(dir, 'msyh.ttc'),
                join(dir, 'segoeuib.ttf'),
                join(dir, 'arialbd.ttf'),
            ],
        };
    }
    return {
        regular: [
            ...customRegular,
            '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
            '/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf',
            '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
            '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
            '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
            '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
            '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
            '/usr/share/fonts/TTF/DejaVuSans.ttf',
        ],
        bold: [
            ...customBold,
            '/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc',
            '/usr/share/fonts/truetype/noto/NotoSansSC-Bold.ttf',
            '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
            '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
            '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
            '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
            '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
            '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
        ],
    };
}
/** Load up to two distinct system TrueType faces per weight (primary CJK + fallback). */
export function loadSystemFonts() {
    if (cachedSystemFonts !== undefined && !process.env.DSH_ASSISTANT_FONT && !process.env.DSH_ASSISTANT_FONT_BOLD) {
        return cachedSystemFonts;
    }
    const load = (paths) => {
        const loaded = [];
        const seen = new Set();
        for (const path of paths) {
            if (seen.has(path))
                continue;
            seen.add(path);
            const face = loadTrueTypeFont(path);
            if (face !== undefined) {
                loaded.push(face);
                // Keep primary CJK face plus one fallback (e.g. Arial Unicode / Helvetica / Segoe UI).
                if (loaded.length >= 3)
                    break;
            }
        }
        return loaded;
    };
    const candidates = systemFontCandidates();
    const chain = { regular: load(candidates.regular), bold: load(candidates.bold) };
    if (!process.env.DSH_ASSISTANT_FONT && !process.env.DSH_ASSISTANT_FONT_BOLD)
        cachedSystemFonts = chain;
    return chain;
}
/** Parse `#rgb`, `#rrggbb`, or `#rrggbbaa`. */
export function parseColor(value) {
    const hex = value.trim().replace(/^#/u, '');
    if (hex.length === 3) {
        return {
            r: parseInt(hex[0] + hex[0], 16),
            g: parseInt(hex[1] + hex[1], 16),
            b: parseInt(hex[2] + hex[2], 16),
            a: 255,
        };
    }
    if (hex.length === 6 || hex.length === 8) {
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255,
        };
    }
    return { r: 0, g: 0, b: 0, a: 255 };
}
/** Minimal 5x7 fallback bitmap font for printable ASCII when no system TrueType font is present. */
const FALLBACK_5X7 = {
    ' ': [0, 0, 0, 0, 0, 0, 0], '!': [4, 4, 4, 4, 4, 0, 4], '"': [10, 10, 0, 0, 0, 0, 0], '#': [10, 31, 10, 10, 31, 10, 0],
    '$': [4, 15, 20, 14, 5, 30, 4], '%': [24, 25, 2, 4, 8, 19, 3], '&': [12, 18, 20, 8, 21, 18, 13], "'": [4, 4, 0, 0, 0, 0, 0],
    '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8], '*': [0, 4, 21, 14, 21, 4, 0], '+': [0, 4, 4, 31, 4, 4, 0],
    ',': [0, 0, 0, 0, 4, 4, 8], '-': [0, 0, 0, 31, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12], '/': [1, 2, 4, 8, 16, 0, 0],
    '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
    '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8],
    '8': [14, 17, 17, 14, 17, 17, 14], '9': [14, 17, 17, 15, 1, 2, 12], ':': [0, 12, 12, 0, 12, 12, 0], ';': [0, 12, 12, 0, 12, 4, 8],
    '<': [2, 4, 8, 16, 8, 4, 2], '=': [0, 0, 31, 0, 31, 0, 0], '>': [8, 4, 2, 1, 2, 4, 8], '?': [14, 17, 1, 2, 4, 0, 4],
    '@': [14, 17, 23, 21, 23, 16, 14], 'A': [14, 17, 17, 31, 17, 17, 17], 'B': [30, 17, 17, 30, 17, 17, 30], 'C': [14, 17, 16, 16, 16, 17, 14],
    'D': [28, 18, 17, 17, 17, 18, 28], 'E': [31, 16, 16, 30, 16, 16, 31], 'F': [31, 16, 16, 30, 16, 16, 16], 'G': [14, 17, 16, 23, 17, 17, 15],
    'H': [17, 17, 17, 31, 17, 17, 17], 'I': [14, 4, 4, 4, 4, 4, 14], 'J': [7, 2, 2, 2, 2, 18, 12], 'K': [17, 18, 20, 24, 20, 18, 17],
    'L': [16, 16, 16, 16, 16, 16, 31], 'M': [17, 27, 21, 21, 17, 17, 17], 'N': [17, 25, 21, 19, 17, 17, 17], 'O': [14, 17, 17, 17, 17, 17, 14],
    'P': [30, 17, 17, 30, 16, 16, 16], 'Q': [14, 17, 17, 17, 21, 18, 13], 'R': [30, 17, 17, 30, 20, 18, 17], 'S': [15, 16, 16, 14, 1, 1, 30],
    'T': [31, 4, 4, 4, 4, 4, 4], 'U': [17, 17, 17, 17, 17, 17, 14], 'V': [17, 17, 17, 17, 17, 10, 4], 'W': [17, 17, 17, 21, 21, 27, 17],
    'X': [17, 17, 10, 4, 10, 17, 17], 'Y': [17, 17, 10, 4, 4, 4, 4], 'Z': [31, 1, 2, 4, 8, 16, 31], '[': [14, 8, 8, 8, 8, 8, 14],
    '\\': [16, 8, 4, 2, 1, 0, 0], ']': [14, 2, 2, 2, 2, 2, 14], '^': [4, 10, 17, 0, 0, 0, 0], '_': [0, 0, 0, 0, 0, 0, 31],
    '`': [8, 4, 0, 0, 0, 0, 0], 'a': [0, 0, 14, 1, 15, 17, 15], 'b': [16, 16, 22, 25, 17, 17, 30], 'c': [0, 0, 14, 16, 16, 17, 14],
    'd': [1, 1, 13, 19, 17, 17, 15], 'e': [0, 0, 14, 17, 31, 16, 14], 'f': [6, 9, 8, 28, 8, 8, 8], 'g': [0, 15, 17, 17, 15, 1, 14],
    'h': [16, 16, 22, 25, 17, 17, 17], 'i': [4, 0, 12, 4, 4, 4, 14], 'j': [2, 0, 6, 2, 2, 18, 12], 'k': [16, 16, 18, 20, 24, 20, 18],
    'l': [12, 4, 4, 4, 4, 4, 14], 'm': [0, 0, 26, 21, 21, 17, 17], 'n': [0, 0, 22, 25, 17, 17, 17], 'o': [0, 0, 14, 17, 17, 17, 14],
    'p': [0, 0, 30, 17, 30, 16, 16], 'q': [0, 0, 13, 19, 15, 1, 1], 'r': [0, 0, 22, 25, 16, 16, 16], 's': [0, 0, 14, 16, 14, 1, 30],
    't': [8, 8, 28, 8, 8, 9, 6], 'u': [0, 0, 17, 17, 17, 19, 13], 'v': [0, 0, 17, 17, 17, 10, 4], 'w': [0, 0, 17, 17, 21, 21, 10],
    'x': [0, 0, 17, 10, 4, 10, 17], 'y': [0, 0, 17, 17, 15, 1, 14], 'z': [0, 0, 31, 2, 4, 8, 31], '{': [6, 8, 8, 16, 8, 8, 6],
    '|': [4, 4, 4, 4, 4, 4, 4], '}': [12, 2, 2, 1, 2, 2, 12], '~': [0, 0, 8, 21, 2, 0, 0],
};
const TOFU_5X7 = [31, 17, 17, 17, 17, 17, 31];
const OVERSAMPLE_Y = 4;
/** In-memory 2D RGBA pixel surface with anti-aliased primitives, TrueType text, and PNG export. */
export class Canvas2D {
    width;
    height;
    data;
    fonts;
    constructor(width, height, fonts = loadSystemFonts()) {
        this.width = width;
        this.height = height;
        this.fonts = fonts;
        this.data = new Uint8Array(width * height * 4);
    }
    /** Blend one pixel at `(x, y)` using source-over alpha compositing. */
    blendPixel(x, y, color, coverage) {
        if (x < 0 || x >= this.width || y < 0 || y >= this.height || coverage <= 0)
            return;
        const sa = (color.a / 255) * (coverage > 1 ? 1 : coverage);
        if (sa <= 0)
            return;
        const idx = (y * this.width + x) * 4;
        if (sa >= 0.999) {
            this.data[idx] = color.r;
            this.data[idx + 1] = color.g;
            this.data[idx + 2] = color.b;
            this.data[idx + 3] = 255;
            return;
        }
        const da = this.data[idx + 3] / 255;
        const outA = sa + da * (1 - sa);
        if (outA <= 0)
            return;
        const inv = 1 - sa;
        this.data[idx] = Math.round((color.r * sa + this.data[idx] * da * inv) / outA);
        this.data[idx + 1] = Math.round((color.g * sa + this.data[idx + 1] * da * inv) / outA);
        this.data[idx + 2] = Math.round((color.b * sa + this.data[idx + 2] * da * inv) / outA);
        this.data[idx + 3] = Math.round(outA * 255);
    }
    /** Fill an axis-aligned rectangle with optional rounded corners (`rx`) and opacity. */
    fillRoundRect(x, y, w, h, rx, color, opacity = 1) {
        if (w <= 0 || h <= 0 || opacity <= 0)
            return;
        const r = Math.max(0, Math.min(rx, w * 0.5, h * 0.5));
        const x0 = Math.max(0, Math.floor(x - 1));
        const y0 = Math.max(0, Math.floor(y - 1));
        const x1 = Math.min(this.width - 1, Math.ceil(x + w + 1));
        const y1 = Math.min(this.height - 1, Math.ceil(y + h + 1));
        // Fast path for opaque full-canvas or unrounded integer rectangles.
        if (r === 0 && opacity >= 0.999 && color.a === 255 && x === Math.floor(x) && y === Math.floor(y) && w === Math.floor(w) && h === Math.floor(h)) {
            const sx = Math.max(0, x);
            const ex = Math.min(this.width, x + w);
            const sy = Math.max(0, y);
            const ey = Math.min(this.height, y + h);
            for (let py = sy; py < ey; py += 1) {
                let idx = (py * this.width + sx) * 4;
                for (let px = sx; px < ex; px += 1) {
                    this.data[idx] = color.r;
                    this.data[idx + 1] = color.g;
                    this.data[idx + 2] = color.b;
                    this.data[idx + 3] = 255;
                    idx += 4;
                }
            }
            return;
        }
        const cx = x + w * 0.5;
        const cy = y + h * 0.5;
        const bx = w * 0.5 - r;
        const by = h * 0.5 - r;
        for (let py = y0; py <= y1; py += 1) {
            const dy = Math.abs(py + 0.5 - cy) - by;
            const qy = Math.max(dy, 0);
            for (let px = x0; px <= x1; px += 1) {
                const dx = Math.abs(px + 0.5 - cx) - bx;
                const qx = Math.max(dx, 0);
                const dist = Math.hypot(qx, qy) + Math.min(Math.max(dx, dy), 0) - r;
                if (dist >= 0.5)
                    continue;
                const cov = dist <= -0.5 ? 1 : 0.5 - dist;
                this.blendPixel(px, py, color, cov * opacity);
            }
        }
    }
    /** Draw a horizontal, vertical, or arbitrary stroke line. */
    drawLine(x1, y1, x2, y2, strokeWidth, color, opacity = 1) {
        if (strokeWidth <= 0 || opacity <= 0)
            return;
        const half = strokeWidth * 0.5;
        if (Math.abs(y1 - y2) < 1e-4) {
            const left = Math.min(x1, x2);
            this.fillRoundRect(left, y1 - half, Math.abs(x2 - x1), strokeWidth, 0, color, opacity);
            return;
        }
        if (Math.abs(x1 - x2) < 1e-4) {
            const top = Math.min(y1, y2);
            this.fillRoundRect(x1 - half, top, strokeWidth, Math.abs(y2 - y1), 0, color, opacity);
            return;
        }
        const dx = x2 - x1;
        const dy = y2 - y1;
        const lenSq = dx * dx + dy * dy;
        if (lenSq === 0)
            return;
        const minX = Math.max(0, Math.floor(Math.min(x1, x2) - half - 1));
        const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x1, x2) + half + 1));
        const minY = Math.max(0, Math.floor(Math.min(y1, y2) - half - 1));
        const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y1, y2) + half + 1));
        for (let py = minY; py <= maxY; py += 1) {
            for (let px = minX; px <= maxX; px += 1) {
                const t = Math.max(0, Math.min(1, ((px + 0.5 - x1) * dx + (py + 0.5 - y1) * dy) / lenSq));
                const dist = Math.hypot(px + 0.5 - (x1 + t * dx), py + 0.5 - (y1 + t * dy)) - half;
                if (dist >= 0.5)
                    continue;
                this.blendPixel(px, py, color, (dist <= -0.5 ? 1 : 0.5 - dist) * opacity);
            }
        }
    }
    /** Measure one string width in pixels at `fontSize`. */
    measureText(text, fontSize, bold = false) {
        let width = 0;
        for (const char of text) {
            const resolved = this.resolveGlyph(char, bold);
            if (resolved !== undefined) {
                width += resolved.face.outline(resolved.gid).advanceWidth * (fontSize / resolved.face.unitsPerEm);
            }
            else {
                width += fontSize * (char.codePointAt(0) <= 0x7f ? 0.6 : 0.85);
            }
        }
        return width;
    }
    /** Render one single-line string anchored at `(x, baselineY)`. */
    drawText(text, x, baselineY, fontSize, color, options = {}) {
        const opacity = options.opacity ?? 1;
        const bold = options.bold === true;
        if (text === '' || fontSize <= 0 || opacity <= 0)
            return;
        let cursorX = x;
        if (options.anchor === 'middle' || options.anchor === 'end') {
            const total = this.measureText(text, fontSize, bold);
            cursorX -= options.anchor === 'middle' ? total * 0.5 : total;
        }
        for (const char of text) {
            const resolved = this.resolveGlyph(char, bold);
            if (resolved !== undefined) {
                const { face, gid, fauxBold } = resolved;
                const scale = fontSize / face.unitsPerEm;
                const outline = face.outline(gid);
                if (outline.segments.length > 0) {
                    this.rasterizeSegments(outline.segments, cursorX, baselineY, scale, color, opacity);
                    if (fauxBold) {
                        const offset = Math.max(0.45, fontSize * 0.025);
                        this.rasterizeSegments(outline.segments, cursorX + offset, baselineY, scale, color, opacity * 0.7);
                    }
                }
                cursorX += outline.advanceWidth * scale;
            }
            else {
                cursorX += this.drawFallbackChar(char, cursorX, baselineY, fontSize, color, opacity);
            }
        }
    }
    resolveGlyph(char, bold) {
        const cp = char.codePointAt(0);
        if (cp === undefined)
            return undefined;
        const primary = bold ? this.fonts.bold : this.fonts.regular;
        for (let i = 0; i < primary.length; i += 1) {
            const face = primary[i];
            const gid = face.glyphIndex(cp);
            if (gid !== 0) {
                // Synthetic bold only when bold requested but the selected face is identical to the primary regular face.
                const fauxBold = bold && this.fonts.regular[0] === face;
                return { face, gid, fauxBold };
            }
        }
        if (bold) {
            for (const face of this.fonts.regular) {
                const gid = face.glyphIndex(cp);
                if (gid !== 0)
                    return { face, gid, fauxBold: true };
            }
        }
        return undefined;
    }
    rasterizeSegments(segments, originX, baselineY, scale, color, opacity) {
        const edges = [];
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        const pushEdge = (x0, y0, x1, y1) => {
            if (y0 === y1)
                return;
            edges.push({ x0, y0, x1, y1 });
            if (x0 < minX)
                minX = x0;
            if (x1 < minX)
                minX = x1;
            if (x0 > maxX)
                maxX = x0;
            if (x1 > maxX)
                maxX = x1;
            if (y0 < minY)
                minY = y0;
            if (y1 < minY)
                minY = y1;
            if (y0 > maxY)
                maxY = y0;
            if (y1 > maxY)
                maxY = y1;
        };
        for (const seg of segments) {
            const x0 = originX + seg.x0 * scale;
            const y0 = baselineY - seg.y0 * scale;
            const x1 = originX + seg.x1 * scale;
            const y1 = baselineY - seg.y1 * scale;
            if (seg.kind === 'line') {
                pushEdge(x0, y0, x1, y1);
            }
            else {
                const cx = originX + seg.cx * scale;
                const cy = baselineY - seg.cy * scale;
                const flat = Math.hypot(cx - 0.5 * (x0 + x1), cy - 0.5 * (y0 + y1));
                const steps = Math.max(1, Math.min(24, Math.ceil(Math.sqrt(flat * 6))));
                let px = x0;
                let py = y0;
                for (let s = 1; s <= steps; s += 1) {
                    const t = s / steps;
                    const inv = 1 - t;
                    const nx = inv * inv * x0 + 2 * inv * t * cx + t * t * x1;
                    const ny = inv * inv * y0 + 2 * inv * t * cy + t * t * y1;
                    pushEdge(px, py, nx, ny);
                    px = nx;
                    py = ny;
                }
            }
        }
        if (edges.length === 0)
            return;
        const rowStart = Math.max(0, Math.floor(minY));
        const rowEnd = Math.min(this.height - 1, Math.floor(maxY));
        const colStart = Math.max(0, Math.floor(minX));
        const colEnd = Math.min(this.width - 1, Math.ceil(maxX));
        if (rowStart > rowEnd || colStart > colEnd)
            return;
        const spanWidth = colEnd - colStart + 1;
        const rowCov = new Float32Array(spanWidth);
        const crossings = [];
        const invSamples = 1 / OVERSAMPLE_Y;
        for (let py = rowStart; py <= rowEnd; py += 1) {
            rowCov.fill(0);
            for (let sub = 0; sub < OVERSAMPLE_Y; sub += 1) {
                const sy = py + (sub + 0.5) * invSamples;
                crossings.length = 0;
                for (const edge of edges) {
                    if ((edge.y0 <= sy && edge.y1 > sy) || (edge.y1 <= sy && edge.y0 > sy)) {
                        const x = edge.x0 + ((sy - edge.y0) * (edge.x1 - edge.x0)) / (edge.y1 - edge.y0);
                        crossings.push({ x, dir: edge.y1 > edge.y0 ? 1 : -1 });
                    }
                }
                if (crossings.length < 2)
                    continue;
                crossings.sort((a, b) => a.x - b.x);
                let winding = 0;
                let spanX = 0;
                for (const cross of crossings) {
                    const prev = winding;
                    winding += cross.dir;
                    if (prev === 0 && winding !== 0) {
                        spanX = cross.x;
                    }
                    else if (prev !== 0 && winding === 0) {
                        const left = Math.max(colStart, spanX);
                        const right = Math.min(colEnd + 1, cross.x);
                        if (right <= left)
                            continue;
                        const first = Math.floor(left);
                        const last = Math.floor(right - 1e-6);
                        if (first === last) {
                            const idx = first - colStart;
                            if (idx >= 0 && idx < spanWidth)
                                rowCov[idx] = rowCov[idx] + (right - left) * invSamples;
                        }
                        else {
                            const firstIdx = first - colStart;
                            if (firstIdx >= 0 && firstIdx < spanWidth)
                                rowCov[firstIdx] = rowCov[firstIdx] + (first + 1 - left) * invSamples;
                            for (let px = first + 1; px < last; px += 1) {
                                const idx = px - colStart;
                                if (idx >= 0 && idx < spanWidth)
                                    rowCov[idx] = rowCov[idx] + invSamples;
                            }
                            const lastIdx = last - colStart;
                            if (lastIdx >= 0 && lastIdx < spanWidth)
                                rowCov[lastIdx] = rowCov[lastIdx] + (right - last) * invSamples;
                        }
                    }
                }
            }
            for (let i = 0; i < spanWidth; i += 1) {
                const cov = rowCov[i];
                if (cov > 0)
                    this.blendPixel(colStart + i, py, color, cov * opacity);
            }
        }
    }
    /** Fallback 5x7 pixel glyph when no system TrueType font covers `char`. */
    drawFallbackChar(char, originX, baselineY, fontSize, color, opacity) {
        const cp = char.codePointAt(0) ?? 0x20;
        const ascii = cp <= 0x7f;
        const rows = FALLBACK_5X7[char] ?? (ascii ? undefined : TOFU_5X7);
        const advance = fontSize * (ascii ? 0.6 : 0.85);
        if (rows === undefined)
            return advance;
        const cell = Math.max(1, fontSize / 8);
        const top = baselineY - cell * 7;
        for (let r = 0; r < rows.length; r += 1) {
            const bits = rows[r];
            for (let c = 0; c < 5; c += 1) {
                if ((bits & (1 << (4 - c))) !== 0) {
                    this.fillRoundRect(originX + c * cell, top + r * cell, cell, cell, 0, color, opacity);
                }
            }
        }
        return advance;
    }
    /** Encode the RGBA surface as a standard 8-bit RGBA PNG buffer. */
    encodePng() {
        const stride = this.width * 4;
        const raw = Buffer.allocUnsafe((stride + 1) * this.height);
        // Sub filter (type 1) compresses flat calendar backgrounds and solid blocks efficiently.
        for (let y = 0; y < this.height; y += 1) {
            const rowOff = y * (stride + 1);
            const srcOff = y * stride;
            raw[rowOff] = 1;
            for (let i = 0; i < stride; i += 1) {
                const left = i >= 4 ? this.data[srcOff + i - 4] : 0;
                raw[rowOff + 1 + i] = (this.data[srcOff + i] - left) & 0xff;
            }
        }
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(this.width, 0);
        ihdr.writeUInt32BE(this.height, 4);
        ihdr[8] = 8; // bit depth
        ihdr[9] = 6; // color type: RGBA
        const idat = deflateSync(raw, { level: 6 });
        return Buffer.concat([
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
            pngChunk('IHDR', ihdr),
            pngChunk('IDAT', idat),
            pngChunk('IEND', Buffer.alloc(0)),
        ]);
    }
}
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1)
            c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[n] = c >>> 0;
    }
    return table;
})();
/** Compute IEEE 802.3 CRC-32 across a list of buffers. */
function crc32(parts) {
    let c = 0xffffffff;
    for (const part of parts) {
        for (let i = 0; i < part.length; i += 1) {
            c = CRC_TABLE[(c ^ part[i]) & 0xff] ^ (c >>> 8);
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}
/** Assemble one PNG chunk (`length + type + data + crc`). */
function pngChunk(type, data) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32([header.subarray(4), data]), 0);
    return Buffer.concat([header, data, crc]);
}
