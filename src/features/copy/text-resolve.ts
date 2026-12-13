/**
 * Regular-mode resolver: the clipboard text a terminal selection made, turned
 * back into the logical text pi-true knows.
 *
 * In regular mode the terminal owns selection and copy, so pi-true never sees
 * a selection object: it watches the system clipboard and compares what was
 * copied with the rows the render hooks recorded (record.ts). The terminal
 * copies screen rows joined with "\n" and trims their trailing whitespace, so
 * a copy of a whole row is exactly that row's record key; a copy that started
 * or ended mid-row is a suffix or a prefix of it (a single line can be an
 * infix). Nothing here touches pi's internals: it is a pure function of the
 * clipboard text and the record, which is what makes it testable.
 *
 * The rules, in the words of DESIGN.md:
 *
 * - every non-blank middle line must be a recorded row key exactly; the first
 *   line may be a suffix of a key, the last a prefix, and a single line an
 *   infix. A line whose row was never recorded (another extension's row, an
 *   evicted entry, text pi did not render) makes the whole copy unrecognised:
 *   the clipboard is left alone rather than rewritten with a guess.
 * - an exact row wins over a partial one; when several rows still match, the
 *   chain of `nextKey` links decides, and if it does not decide, the copy is
 *   left alone.
 * - prose is rebuilt with the fullscreen resolver's own join rules
 *   (resolveProse): pairs joined with the whitespace the wrapper dropped,
 *   decoration prefixes stripped only when the line starts at column 0, hard
 *   newlines kept. Tables become one cell's text or a rectangle of whole cells
 *   as TSV, borders skipped, exactly like a fullscreen table gesture.
 * - a result identical to the clipboard text is not a rewrite: undefined.
 */
import type { Entry, ProvenanceRecord, TableGrid } from "./record.ts";
import { resolveProse } from "./resolve.ts";
import { columnAt, nearestColumn } from "./table-select.ts";
import { assembleTsv } from "./tsv.ts";

/** The one pi-tui util this resolver needs (injected, so the module stays pure). */
export interface WidthUtils {
  visibleWidth(text: string): number;
}

/**
 * A partial line that is a suffix/prefix/infix of more rows than this cannot be
 * disambiguated reliably (the record is keyed by row text, so a short copied
 * fragment can match thousands of rows). Such a copy is left alone.
 */
export const MAX_PARTIAL_CANDIDATES = 512;

/** Candidate chains tried for one clipboard text before it is given up as ambiguous. */
const MAX_ATTEMPTS = 4096;

/** One copied line matched against one recorded row. */
interface Match {
  key: string;
  entry: Entry;
  /** First column of the copied line inside the row, in content coordinates. */
  start: number;
  /** One past the last column of the copied line inside the row. */
  end: number;
  /** 0: the line is the whole row; 1: the line is a partial row. */
  rank: 0 | 1;
}

function isTableEntry(entry: Entry | undefined): entry is Extract<Entry, { table: TableGrid }> {
  return entry?.kind === "tableRow" || entry?.kind === "tableBorder";
}

/** Terminals trim the whitespace they pad a row with; a CRLF clipboard keeps the CR. */
function trimLine(line: string): string {
  return line.replace(/[ \t\r]+$/u, "");
}

function exactMatch(key: string, entry: Entry, utils: WidthUtils): Match {
  return { key, entry, start: 0, end: utils.visibleWidth(key), rank: 0 };
}

/** Rows whose text ends with `line` (a selection that started mid-row). */
function suffixMatches(line: string, record: ProvenanceRecord, utils: WidthUtils): Match[] | undefined {
  const out: Match[] = [];
  const lineWidth = utils.visibleWidth(line);
  for (const key of record.keys()) {
    if (key.length <= line.length || !key.endsWith(line)) continue;
    const entry = record.get(key);
    if (!entry) continue;
    out.push({ key, entry, start: Math.max(0, utils.visibleWidth(key) - lineWidth), end: utils.visibleWidth(key), rank: 1 });
    if (out.length > MAX_PARTIAL_CANDIDATES) return undefined;
  }
  return out;
}

/** Rows whose text starts with `line` (a selection that ended mid-row). */
function prefixMatches(line: string, record: ProvenanceRecord, utils: WidthUtils): Match[] | undefined {
  const out: Match[] = [];
  for (const key of record.keys()) {
    if (key.length <= line.length || !key.startsWith(line)) continue;
    const entry = record.get(key);
    if (!entry) continue;
    out.push({ key, entry, start: 0, end: utils.visibleWidth(line), rank: 1 });
    if (out.length > MAX_PARTIAL_CANDIDATES) return undefined;
  }
  return out;
}

/** Rows that contain `line` somewhere (a single-line selection). */
function infixMatches(line: string, record: ProvenanceRecord, utils: WidthUtils): Match[] | undefined {
  const out: Match[] = [];
  const lineWidth = utils.visibleWidth(line);
  for (const key of record.keys()) {
    if (key.length <= line.length) continue;
    const at = key.indexOf(line);
    if (at < 0) continue;
    const entry = record.get(key);
    if (!entry) continue;
    out.push({
      key,
      entry,
      start: utils.visibleWidth(key.slice(0, at)),
      end: utils.visibleWidth(key.slice(0, at)) + lineWidth,
      rank: 1,
    });
    if (out.length > MAX_PARTIAL_CANDIDATES) return undefined;
  }
  return out;
}

function exactLine(line: string, record: ProvenanceRecord, utils: WidthUtils): Match | undefined {
  const entry = record.get(line);
  return entry ? exactMatch(line, entry, utils) : undefined;
}

/** Candidates for the first line of a multi-line copy: exact, else suffixes. */
function firstCandidates(line: string, record: ProvenanceRecord, utils: WidthUtils): Match[] | undefined {
  const exact = exactLine(line, record, utils);
  if (exact) return [exact];
  return suffixMatches(line, record, utils);
}

/** Candidates for the last line of a multi-line copy: exact, else prefixes. */
function lastCandidates(line: string, record: ProvenanceRecord, utils: WidthUtils): Match[] | undefined {
  const exact = exactLine(line, record, utils);
  if (exact) return [exact];
  return prefixMatches(line, record, utils);
}

/**
 * Rebuild one candidate chain. `matches[i]` is undefined for a blank line,
 * which carries no provenance and is kept as it is.
 */
function build(matches: Array<Match | undefined>, lines: string[], utils: WidthUtils): string | undefined {
  const entries = matches.map((match) => match?.entry);
  const tableEntries = entries.filter(isTableEntry);
  if (tableEntries.length > 0) {
    if (entries.some((entry) => entry !== undefined && !isTableEntry(entry))) return undefined;
    return buildTable(matches, tableEntries[0].table);
  }
  // Prose: the chain must be exactly the one that was rendered. A pair whose
  // recorded next row is not the next copied line means these lines are not
  // siblings of one wrap, so the copy is not understood.
  for (let i = 0; i + 1 < matches.length; i++) {
    const entry = entries[i];
    if (entry?.kind !== "pair") continue;
    if (entry.nextKey !== (matches[i + 1]?.key ?? "")) return undefined;
  }
  const keys = matches.map((match) => match?.key ?? "");
  const spans = matches.map((match) => (match ? { start: match.start, end: match.end } : { start: 0, end: 0 }));
  const result = resolveProse(lines, keys, entries, spans);
  return result === "" ? undefined : result;
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}

/**
 * Tables: cell rows in the copied lines decide the covered cells; border rows
 * draw nothing and are skipped. The selection's start and end columns come
 * from the partial first/last line, the same geometry a fullscreen drag uses
 * (table-select.ts): one cell means that cell's whole text, anything wider is
 * the rectangle of covered cells as TSV.
 */
function buildTable(matches: Array<Match | undefined>, grid: TableGrid): string | undefined {
  if (grid.columns.length === 0) return undefined;
  let firstIndex = -1;
  let lastIndex = -1;
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    if (!match) continue;
    if (!isTableEntry(match.entry) || match.entry.table !== grid) return undefined;
    if (match.entry.kind !== "tableRow") continue;
    if (firstIndex < 0) firstIndex = i;
    lastIndex = i;
  }
  if (firstIndex < 0 || lastIndex < 0) return undefined;
  // A blank line inside the covered rows is content we did not render.
  for (let i = firstIndex; i <= lastIndex; i++) {
    if (!matches[i]) return undefined;
  }
  const first = matches[firstIndex];
  const last = matches[lastIndex];
  if (!first || !last) return undefined;

  const startCell = columnAt(grid, first.start) ?? nearestColumn(grid, first.start);
  const endColumn = Math.max(0, last.end - 1);
  const endCell = columnAt(grid, endColumn) ?? nearestColumn(grid, endColumn);

  const sourceRows: number[] = [];
  for (let i = firstIndex; i <= lastIndex; i++) {
    const entry = matches[i]?.entry;
    if (entry?.kind === "tableRow" && entry.table === grid) sourceRows.push(entry.sourceRow);
  }
  if (sourceRows.length === 0) return undefined;
  const unique = [...new Set(sourceRows)];
  const rowStart = Math.min(...unique);
  const rowEnd = Math.max(...unique);

  if (unique.length === 1 && startCell === endCell) {
    return grid.rows[unique[0]]?.cells[startCell];
  }
  for (let row = rowStart; row <= rowEnd; row++) {
    const cells = grid.rows[row]?.cells;
    if (!cells || cells.length !== grid.columns.length) return undefined;
  }
  const columnStart = Math.min(startCell, endCell);
  const columnEnd = Math.max(startCell, endCell);
  const text = assembleTsv(grid, range(rowStart, rowEnd), range(columnStart, columnEnd));
  return text === "" ? undefined : text;
}

/**
 * Best-scoring candidate chain wins; two different texts at the same score are
 * an ambiguity and leave the clipboard alone. `levels` is ordered from most to
 * least likely (a whole row beats a partial line) and lazy: a pathological copy
 * (a one-letter fragment matching thousands of rows) is abandoned instead of
 * building every combination first.
 */
function pick(levels: Array<() => Iterable<() => string | undefined>>): string | undefined {
  let attempts = 0;
  for (const level of levels) {
    const outputs = new Set<string>();
    for (const attempt of level()) {
      if (++attempts > MAX_ATTEMPTS) return undefined;
      const result = attempt();
      if (result === undefined) continue;
      outputs.add(result);
      if (outputs.size > 1) return undefined; // ambiguous at the best level
    }
    if (outputs.size === 1) return outputs.values().next().value;
  }
  return undefined;
}

function resolveSingle(line: string, record: ProvenanceRecord, utils: WidthUtils): string | undefined {
  const exact = exactLine(line, record, utils);
  const candidates = exact ? [exact] : infixMatches(line, record, utils);
  if (!candidates || candidates.length === 0) return undefined;
  const levels = [
    candidates.filter((match) => match.rank === 0),
    candidates.filter((match) => match.rank === 1),
  ].map((group) => () => group.map((match) => () => build([match], [line], utils)));
  return pick(levels);
}

/**
 * Resolve a clipboard text made of recorded rows. Returns the logical text, or
 * undefined when the copy is not fully recognised (the caller then leaves the
 * clipboard untouched).
 */
export function resolveCopiedText(
  text: string,
  record: ProvenanceRecord,
  utils: WidthUtils,
): string | undefined {
  if (typeof text !== "string" || text === "" || record.size === 0) return undefined;
  const lines = text.split("\n").map(trimLine);
  // Blank rows at the edges carry nothing to resolve (a selection that ended
  // on the blank row below a paragraph, or a trailing newline): match the core
  // and keep the edges as they are.
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === "") start += 1;
  while (end > start && lines[end - 1] === "") end -= 1;
  if (start === end) return undefined;
  const core = lines.slice(start, end);
  const result =
    core.length === 1 ? resolveSingle(core[0], record, utils) : resolveMulti(core, record, utils);
  if (result === undefined) return undefined;
  const resolved = "\n".repeat(start) + result + "\n".repeat(lines.length - end);
  if (resolved === text) return undefined;
  return resolved;
}

function resolveMulti(lines: string[], record: ProvenanceRecord, utils: WidthUtils): string | undefined {
  const first = firstCandidates(lines[0], record, utils);
  const last = lastCandidates(lines[lines.length - 1], record, utils);
  if (!first || !last || first.length === 0 || last.length === 0) return undefined;
  const middles: Array<Match | undefined> = [];
  for (let i = 1; i < lines.length - 1; i++) {
    if (lines[i] === "") {
      middles.push(undefined);
      continue;
    }
    const match = exactLine(lines[i], record, utils);
    if (!match) return undefined;
    middles.push(match);
  }
  const candidates = (firstMatch: Match, lastMatch: Match) => [firstMatch, ...middles, lastMatch];
  const byRank = (matches: Match[], rank: 0 | 1) => matches.filter((match) => match.rank === rank);
  const ordered = [
    [byRank(first, 0), byRank(last, 0)],
    [byRank(first, 0), byRank(last, 1)],
    [byRank(first, 1), byRank(last, 0)],
    [byRank(first, 1), byRank(last, 1)],
  ].map(([firsts, lasts]) => function* () {
    for (const firstMatch of firsts) {
      for (const lastMatch of lasts) yield () => build(candidates(firstMatch, lastMatch), lines, utils);
    }
  });
  return pick(ordered);
}
