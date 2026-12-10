/**
 * TuiAltScreen hooks: table-aware selection.
 *
 * Two layers:
 *
 * 1. Selection (this file's first four patches). A drag that starts in a
 *    recorded table cell becomes a selection of whole cells: one cell while
 *    the pointer stays inside it, a rectangle of cells once it leaves. The
 *    layer patches the members pi uses to shape a selection, so the highlight
 *    and the copied text come from the same bounds and neither can bleed into
 *    borders, margins or neighbouring cells:
 *      - getWordSelection: a double click on a cell selects the cell.
 *      - getLineSelection: a triple click on a table row selects the row.
 *      - getSelectionBounds: the selection is widened to the whole cell rows
 *        it covers, so pi paints and copies every line of them.
 *      - getSelectionColumns: each line is cut to the selected cells (content
 *        coordinates when copying, screen coordinates when drawing).
 *    A press outside a recorded cell changes nothing.
 *
 * 2. Copy (getActiveSelectionText). The original implementation stays as the
 *    fallback (unrecorded rows and any resolution error produce what pi copies
 *    today). Source lines come from the instance's own private
 *    `getSelectionSourceLine`, the accessor the original uses for the same job.
 *
 * Every private member is part of verifyTargets; the fields this layer reads
 * (`selectionAnchor`, `selectionFocus`) are checked here, at selection time,
 * because they live on the instance and vanish without a prototype trace.
 */
import type { HostClasses, TuiUtils } from "../host.ts";
import type { Entry, ProvenanceRecord } from "../record.ts";
import { patch } from "../patch.ts";
import { resolveSelection } from "../resolve.ts";
import {
  cellAt,
  cellPlanAt,
  columnWindow,
  hasCellText,
  planFor,
  planText,
  rowPlanAt,
  textEndColumn,
  type Lookup,
  type Plan,
} from "../table-select.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

function debugLog(...parts: unknown[]): void {
  if (process.env.PI_TRUE_COPY_DEBUG) console.error("[pi-true-copy]", ...parts);
}

export function installAltScreenHooks(classes: HostClasses, record: ProvenanceRecord, utils: TuiUtils): void {
  const proto = classes.TuiAltScreen.prototype;

  const lookupFrom = (alt: any, point: any): Lookup => (row: number) => {
    const line = alt.getSelectionSourceLine({ row, col: 0, scrollView: point?.scrollView });
    return typeof line === "string" ? record.get(keyOf(line, utils)) : undefined;
  };

  /** The plan of the live selection, cached per anchor/focus pair (one per drag step). */
  const plans = new WeakMap<object, { anchor: object; focus: object; plan: Plan | null }>();
  const planOf = (alt: any): Plan | null => {
    const anchor = alt.selectionAnchor;
    const focus = alt.selectionFocus;
    if (!anchor || !focus || anchor.scrollView !== focus.scrollView) return null;
    const cached = plans.get(alt);
    if (cached && cached.anchor === anchor && cached.focus === focus) return cached.plan;
    let plan: Plan | null = null;
    try {
      const lookup = lookupFrom(alt, anchor);
      const hit = cellAt(lookup(anchor.row), anchor.col);
      if (hit) plan = planFor(lookup, { row: anchor.row, hit }, focus) ?? null;
    } catch {
      plan = null;
    }
    plans.set(alt, { anchor, focus, plan });
    return plan;
  };

  const windowOf = (plan: Plan): { start: number; end: number } =>
    plan.kind === "cell"
      ? columnWindow(plan.grid, plan.column, plan.column)
      : columnWindow(plan.grid, plan.columns[0], plan.columns[1]);

  patch(proto, "getWordSelection", (original) => function (this: any, point: any) {
    try {
      const hit = cellPlanAt(lookupFrom(this, point), point.row, point.col);
      if (hit) {
        const window = columnWindow(hit.grid, hit.column, hit.column);
        return {
          start: { ...point, row: hit.first, col: window.start },
          end: { ...point, row: hit.last, col: window.end, boundary: true },
        };
      }
    } catch {
      // fall through: pi's own word
    }
    return original.call(this, point);
  });

  patch(proto, "getLineSelection", (original) => function (this: any, point: any) {
    try {
      const row = rowPlanAt(lookupFrom(this, point), point.row, point.col);
      if (row) {
        const window = columnWindow(row.grid, 0, row.grid.columns.length - 1);
        return {
          start: { ...point, row: row.first, col: window.start },
          end: { ...point, row: row.last, col: window.end, boundary: true },
        };
      }
    } catch {
      // fall through: pi's own line
    }
    return original.call(this, point);
  });

  patch(proto, "getSelectionBounds", (original) => function (this: any) {
    const bounds = original.call(this);
    if (!bounds) return bounds;
    try {
      const plan = planOf(this);
      if (!plan) return bounds;
      const window = windowOf(plan);
      return {
        start: { ...bounds.start, row: plan.first, col: window.start },
        end: { ...bounds.end, row: plan.last, col: window.end, boundary: true },
      };
    } catch {
      return bounds;
    }
  });

  patch(proto, "getSelectionColumns", (original) => function (
    this: any,
    line: string,
    row: number,
    selection: any,
    minColumn?: number,
    maxColumn?: number,
  ) {
    const fallback = () =>
      original.call(this, line, row, selection, minColumn ?? 0, maxColumn ?? utils.visibleWidth(line));
    try {
      const plan = planOf(this);
      if (!plan) return fallback();
      const bounds = this.getSelectionBounds();
      if (!bounds) return fallback();
      const window = windowOf(plan);
      // Drawing passes screen columns (the line pi composites, scrollbar and
      // all), copying passes content columns; both are offset from the bounds
      // by the same amount, so one shift serves both. Nothing is looked up by
      // row text here: the composited line is not the recorded one.
      const shift = selection.start.col - bounds.start.col;
      const low = minColumn ?? 0;
      const high = maxColumn ?? utils.visibleWidth(line);
      const start = Math.max(low, shift + window.start);
      const end = Math.min(high, textEndColumn(line, shift + window.start, shift + window.end, utils));
      // Border, separator and padding rows carry no text: the table's frame
      // never becomes part of the highlight.
      if (end <= start || !hasCellText(line, start, end, utils)) return { start: 0, end: 0 };
      debugLog(`${plan.kind} row=${row} shift=${shift} window=${window.start}..${window.end} -> ${start}..${end}`);
      return { start, end };
    } catch {
      return fallback();
    }
  });

  patch(proto, "getActiveSelectionText", (original) => function (this: any) {
    const base = original.call(this);
    if (base === undefined || base === "") return base;
    try {
      // A selection anchored in a recorded cell copies from the plan, not from
      // the screen rows: the plan already knows the whole cells it covers.
      const plan = planOf(this);
      if (plan) {
        const text = planText(plan);
        if (text !== "") return text;
      }
      const resolved = resolveFromAltScreen(this, base, record, utils);
      return resolved ?? base;
    } catch {
      return base; // original text on any error at copy time
    }
  });
}

function keyOf(line: string, utils: TuiUtils): string {
  return utils.stripTerminalSequences(line).trimEnd();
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
    rowKeys.push(keyOf(line, utils));
    const span = alt.getSelectionColumns(line, row, selection);
    if (span) rowSpans.push({ start: span.start, end: span.end });
    else rowSpans.push({ start: 0, end: 0 });
  }
  return resolveSelection({ rows, rowKeys, rowSpans }, record);
}
