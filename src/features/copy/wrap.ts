/**
 * Wrap analysis: given the logical lines a renderer wrapped and the width it
 * wrapped at, reconstruct which rendered rows are soft-wrap siblings and the
 * whitespace the wrapper dropped between them.
 *
 * Property of pi-tui's wrapTextWithAnsi we rely on (verified against 1.9.0):
 * the wrapped rows, in order, are slices of the logical line; the only text
 * missing between consecutive rows is a run of whitespace the wrapper trimmed.
 * So for rows (w0, w1) of a logical line L, strip(L) = strip(w0) + gap + strip(w1)
 * with `gap` all-whitespace ("" for CJK and forced long-token breaks).
 */
import type { TuiUtils } from "./surface.ts";

export interface SegmentAnalysis {
  rows: string[];
  /** joins[i] is the joiner between rows[i] and rows[i+1]; null when not a pair. */
  joins: Array<string | null>;
}

export interface WrapGroup extends SegmentAnalysis {
  /** Per row: decoration prefix to strip when the row continues the previous one; undefined for group heads. */
  contPrefixes: Array<string | undefined>;
}

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

/** Analyze one hard-line-free segment already wrapped into `segRows`. */
export function analyzeSegment(
  segment: string,
  segRows: string[],
  utils: TuiUtils,
): SegmentAnalysis | null {
  if (segRows.length === 0) return null;
  const source = utils.stripTerminalSequences(segment);
  const joins: Array<string | null> = [];
  let pos = 0;
  for (let j = 0; j < segRows.length; j++) {
    const rowText = utils.stripTerminalSequences(segRows[j]).trimEnd();
    if (!source.startsWith(rowText, pos)) return null;
    pos += rowText.length;
    if (j === segRows.length - 1) {
      joins.push(null);
      break;
    }
    const nextText = utils.stripTerminalSequences(segRows[j + 1]).trimEnd();
    if (source.startsWith(nextText, pos)) {
      joins.push("");
      continue;
    }
    // Skip the whitespace run the wrapper dropped, up to where the next row starts.
    let p = pos;
    let matched = -1;
    while (p < source.length && isWhitespaceChar(source[p])) {
      p += 1;
      if (source.startsWith(nextText, p)) {
        matched = p;
        break;
      }
    }
    if (matched < 0) return null;
    joins.push(source.slice(pos, matched));
    pos = matched;
  }
  return { rows: segRows, joins };
}

/**
 * Wrap logical lines the way the renderer did and derive wrap pairs.
 * `preWrapped` is the renderer's own output for these lines (rows already
 * wrapped); when it is absent we wrap ourselves.
 */
export function wrapLogicalLines(
  logicalLines: string[],
  width: number,
  utils: TuiUtils,
  preWrapped?: string[],
): WrapGroup | null {
  const rows: string[] = [];
  const joins: Array<string | null> = [];
  const contPrefixes: Array<string | undefined> = [];
  let cursor = 0;
  for (const line of logicalLines) {
    const segments = line.split(/\r\n|\r|\n/);
    const perSegment = segments.map((segment) => utils.wrapTextWithAnsi(segment, width));
    const total = perSegment.reduce((sum, group) => sum + group.length, 0);
    const joint = utils.wrapTextWithAnsi(line, width);
    const useJoint = preWrapped === undefined && joint.length === total;
    let lineCursor = 0;
    for (let s = 0; s < segments.length; s++) {
      const segRows = perSegment[s];
      const analysis = analyzeSegment(segments[s], segRows, utils);
      if (!analysis) return null;
      for (let j = 0; j < segRows.length; j++) {
        if (preWrapped !== undefined) {
          const preIndex = cursor + j;
          if (preIndex >= preWrapped.length) return null;
          rows.push(preWrapped[preIndex]);
        } else {
          rows.push(useJoint ? joint[lineCursor + j] : segRows[j]);
        }
        joins.push(j < segRows.length - 1 ? analysis.joins[j] : null);
        contPrefixes.push(undefined);
      }
      cursor += segRows.length;
      lineCursor += segRows.length;
    }
  }
  if (preWrapped !== undefined && cursor !== preWrapped.length) return null;
  return { rows, joins, contPrefixes };
}
