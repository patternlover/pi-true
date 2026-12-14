/**
 * Selection text resolver: rebuild the text a fullscreen selection copies from
 * the provenance record. Everything it cannot resolve confidently is returned
 * as null and the caller falls back to pi's original text (DESIGN.md failure
 * policy: original text on any error at copy time).
 */
import type { Entry, ProvenanceRecord, TableGrid } from "./record.ts";
import { assembleTsv } from "./tsv.ts";

export interface ColumnSpan {
  start: number;
  end: number;
}

export interface SelectionInput {
  /** Per selected row: the text pi copies for that row (sliced, stripped, trimmed). */
  rows: string[];
  /** Per selected row: the full source line stripped and trailing-trimmed (record key). */
  rowKeys: string[];
  /** Per selected row: the selected column span in content coordinates. */
  rowSpans: ColumnSpan[];
}

function isTableEntry(entry: Entry | undefined): boolean {
  return entry?.kind === "tableRow" || entry?.kind === "tableBorder";
}

/**
 * Join soft-wrap pairs: consecutive rows whose record says they are siblings of
 * one logical line are merged with the wrapper-dropped whitespace; decoration
 * prefixes are stripped first (head prefix from the group's first row,
 * continuation prefix from each following row).
 */
export function resolveProse(
  rows: string[],
  rowKeys: string[],
  entries: Array<Entry | undefined>,
  rowSpans: ColumnSpan[],
): string {
  const out: string[] = [];
  let i = 0;
  // Prefixes are only stripped from rows whose selection starts at column 0:
  // a partial row can start with the same characters as the prefix by
  // coincidence, and stripping then would corrupt the text.
  const startsAtZero = (index: number): boolean => rowSpans[index]?.start === 0;
  while (i < rows.length) {
    let current = rows[i];
    const head = entries[i];
    let headPrefix: string | undefined;
    if (head?.kind === "pair") headPrefix = head.headPrefix;
    else if (head?.kind === "line") headPrefix = head.prefix;
    if (headPrefix && startsAtZero(i)) {
      if (current.startsWith(headPrefix)) current = current.slice(headPrefix.length);
    }
    while (i + 1 < rows.length) {
      const pair = entries[i];
      if (pair?.kind !== "pair") break;
      if (pair.nextKey !== rowKeys[i + 1]) break;
      let next = rows[i + 1];
      if (pair.contPrefix) {
        if (!startsAtZero(i + 1) || !next.startsWith(pair.contPrefix)) break;
        next = next.slice(pair.contPrefix.length);
      }
      current += pair.joiner + next;
      i += 1;
    }
    out.push(current);
    i += 1;
  }
  return out.join("\n");
}

function resolveTable(
  grid: TableGrid,
  entries: Array<Entry | undefined>,
  input: SelectionInput,
): string | null {
  const covered: number[] = [];
  const seen = new Set<number>();
  for (const entry of entries) {
    if (entry?.kind !== "tableRow") continue;
    if (!seen.has(entry.sourceRow)) {
      seen.add(entry.sourceRow);
      covered.push(entry.sourceRow);
    }
  }
  if (covered.length === 0) return null;
  // Covered columns = intersection over the selected rows: a vertical band
  // inside one column keeps that column; a wide drag keeps all columns.
  // Interior rows of a multi-row selection are full-width by construction.
  // A row whose span is empty carries no selected text (a wrapped cell's last
  // line where this column is already blank): it constrains nothing.
  const spans = input.rowSpans.filter((span) => span.end > span.start);
  if (spans.length === 0) return null;
  const columns: number[] = [];
  grid.columns.forEach((column, index) => {
    const covered = spans.every((span) => column.start < span.end && column.start + column.width > span.start);
    if (covered) columns.push(index);
  });
  if (columns.length === 0) return null;
  for (const rowIndex of covered) {
    const row = grid.rows[rowIndex];
    if (!row || row.cells.length !== grid.columns.length) return null;
  }
  if (covered.length === 1 && columns.length === 1) {
    return grid.rows[covered[0]].cells[columns[0]];
  }
  return assembleTsv(grid, covered, columns);
}

/**
 * Resolve the copied text for a selection. Blank full rows carry no entry and
 * are tolerated next to table rows; any other mix of recorded and unrecorded
 * content falls back to null.
 */
export function resolveSelection(input: SelectionInput, record: ProvenanceRecord): string | null {
  const { rows, rowKeys } = input;
  const entries = rowKeys.map((key) => record.get(key));
  if (entries.some(isTableEntry)) {
    const tables = new Set<TableGrid>();
    for (let i = 0; i < rows.length; i++) {
      const entry = entries[i];
      if (isTableEntry(entry)) tables.add((entry as { table: TableGrid }).table);
      else if (entry !== undefined || rowKeys[i] !== "") {
        // Non-blank row without a table entry: mixed selection, fall back.
        return null;
      }
    }
    if (tables.size !== 1) return null;
    const grid = tables.values().next().value;
    if (!grid) return null;
    return resolveTable(grid, entries, input);
  }
  return resolveProse(rows, rowKeys, entries, input.rowSpans);
}
