/**
 * TuiAltScreen hook: replace getActiveSelectionText with the resolver. The
 * original implementation stays as the fallback (unrecorded rows and any
 * resolution error produce exactly what pi copies today).
 *
 * Source lines come from the instance's own private `getSelectionSourceLine`,
 * the accessor the original implementation uses for the same job: it reads the
 * ScrollView box's content lines (or the previous screen) per row without the
 * extension ever touching pi-tui's layout internals. The member is part of
 * verifyTargets, so a pi release that renames it fails the install instead of
 * silently copying screen rows.
 */
import type { HostClasses, TuiUtils } from "../host.ts";
import type { ProvenanceRecord } from "../record.ts";
import { patch } from "../patch.ts";
import { resolveSelection } from "../resolve.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

export function installAltScreenHooks(
  classes: HostClasses,
  record: ProvenanceRecord,
  utils: TuiUtils,
): void {
  const proto = classes.TuiAltScreen.prototype;
  patch(proto, "getActiveSelectionText", (original) => function (this: any) {
    const base = original.call(this);
    if (base === undefined || base === "") return base;
    try {
      const resolved = resolveFromAltScreen(this, base, record, utils);
      return resolved ?? base;
    } catch {
      return base; // original text on any error at copy time
    }
  });
}

function resolveFromAltScreen(
  alt: any,
  baseText: string,
  record: ProvenanceRecord,
  utils: TuiUtils,
): string | null {
  const selection = alt.getSelectionBounds?.();
  if (!selection || !selection.start || !selection.end) return null;

  const startRow = selection.start.row;
  const endRow = selection.end.row;
  const rows = baseText.split("\n");
  if (rows.length !== endRow - startRow + 1) return null;

  const rowKeys: string[] = [];
  const rowSpans: Array<{ start: number; end: number }> = [];
  for (let row = startRow; row <= endRow; row++) {
    // Only row and scrollView matter to the accessor; col keeps the point shaped
    // like the selection points pi builds.
    const point = { ...selection.start, row };
    const line = alt.getSelectionSourceLine(point);
    if (typeof line !== "string") return null;
    rowKeys.push(utils.stripTerminalSequences(line).trimEnd());
    const columns = alt.getSelectionColumns(line, row, selection);
    rowSpans.push({ start: columns.start, end: columns.end });
  }
  return resolveSelection({ rows, rowKeys, rowSpans }, record);
}
