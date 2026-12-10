/**
 * Markdown hooks: record provenance while pi renders Markdown blocks.
 *
 * pi-tui 1.9.0 wraps lines at these sites (DESIGN.md assumed renderToken/
 * renderList wrap; in reality renderToken returns logical lines and the
 * wrapping happens in renderBlock, inside renderList, inside the blockquote
 * case of renderToken, and in wrapCellText). So we hook the wrapping sites:
 *
 *   - Markdown.prototype.renderBlock  (top-level blocks: margins + padding)
 *   - Markdown.prototype.wrapCellText (table cells; captures column widths)
 *
 * renderToken / renderList / renderTable are re-called for derivation only;
 * the derived rows are verified against the actual rendered lines before
 * anything is recorded (mismatch -> no record -> pi's original copy).
 */
import type { HostClasses, TuiUtils } from "../host.ts";
import type { ProvenanceRecord, TableGrid } from "../record.ts";
import { patch } from "../patch.ts";
import { wrapLogicalLines, type WrapGroup } from "../wrap.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface CellCapture {
  text: string;
  maxWidth: number;
  lines: string[];
}

interface Derived {
  rows: string[];
  joins: Array<string | null>;
  /** Per row: visible decoration prefix to strip when this row continues the previous one. */
  contPrefixes: Array<string | undefined>;
}

function repeatSpaces(n: number): string {
  return " ".repeat(Math.max(0, n));
}

/** Re-derive a list's rendered rows and wrap joins, mirroring renderList(). */
function deriveListRows(
  md: any,
  token: any,
  depth: number,
  width: number,
  styleContext: any,
  utils: TuiUtils,
): Derived | null {
  const rows: string[] = [];
  const joins: Array<string | null> = [];
  const contPrefixes: Array<string | undefined> = [];
  const indent = "    ".repeat(depth);
  const startNumber = typeof token.start === "number" ? token.start : 1;
  const preserve = md.options?.preserveOrderedListMarkers === true;
  for (let i = 0; i < token.items.length; i++) {
    const item = token.items[i];
    const isLastItem = i === token.items.length - 1;
    let bullet: string;
    if (token.ordered) {
      bullet = preserve ? (md.getOrderedListMarker(item) ?? `${startNumber + i}. `) : `${startNumber + i}. `;
    } else {
      bullet = preserve ? (md.getUnorderedListMarker(item) ?? "- ") : "- ";
    }
    const taskMarker = item.task ? `[${item.checked ? "x" : " "}] ` : "";
    const marker = bullet + taskMarker;
    const firstPrefix = indent + md.theme.listBullet(marker) + (styleContext?.stylePrefix ?? "");
    const continuationPrefix = indent + repeatSpaces(utils.visibleWidth(marker));
    const itemWidth = Math.max(1, width - utils.visibleWidth(firstPrefix));
    let renderedAnyLine = false;
    for (const itemToken of item.tokens) {
      if (itemToken.type === "list") {
        const nested = deriveListRows(md, itemToken, depth + 1, width, styleContext, utils);
        if (!nested) return null;
        for (let j = 0; j < nested.rows.length; j++) {
          rows.push(nested.rows[j]);
          joins.push(nested.joins[j] ?? null);
          contPrefixes.push(nested.contPrefixes[j]);
        }
        renderedAnyLine = true;
        continue;
      }
      const itemLines = md.renderToken(itemToken, itemWidth, undefined, styleContext);
      const group = wrapLogicalLines(itemLines, itemWidth, utils);
      if (!group) return null;
      for (let j = 0; j < group.rows.length; j++) {
        const isContinuation = renderedAnyLine;
        rows.push((isContinuation ? continuationPrefix : firstPrefix) + group.rows[j]);
        joins.push(group.joins[j] ?? null);
        contPrefixes.push(isContinuation ? continuationPrefix : undefined);
        renderedAnyLine = true;
      }
    }
    if (!renderedAnyLine) {
      rows.push(firstPrefix);
      joins.push(null);
      contPrefixes.push(undefined);
    }
    if (token.loose && !isLastItem) {
      rows.push("");
      joins.push(null);
      contPrefixes.push(undefined);
    }
  }
  return { rows, joins, contPrefixes };
}

/** Re-derive a blockquote's rendered rows and wrap joins, mirroring renderToken's quote case. */
function deriveQuoteRows(
  md: any,
  token: any,
  width: number,
  nextTokenType: any,
  styleContext: any,
  utils: TuiUtils,
): Derived | null {
  const rows: string[] = [];
  const joins: Array<string | null> = [];
  const contPrefixes: Array<string | undefined> = [];
  const quoteStyle = (text: string) => md.theme.quote(md.theme.italic(text));
  const quoteStylePrefix = md.getStylePrefix(quoteStyle);
  const applyQuoteStyle = (line: string) => {
    if (!quoteStylePrefix) return quoteStyle(line);
    return quoteStyle(line.replace(/\x1b\[0m/g, `\x1b[0m${quoteStylePrefix}`));
  };
  const quoteTokens = token.tokens || [];
  if (width < 3) {
    for (let i = 0; i < quoteTokens.length; i++) {
      const out = md.renderToken(quoteTokens[i], width, quoteTokens[i + 1]?.type, styleContext);
      for (const row of out) {
        rows.push(row);
        joins.push(null);
        contPrefixes.push(undefined);
      }
    }
    return { rows, joins, contPrefixes };
  }
  const quoteContentWidth = width - 2;
  const quoteInlineStyleContext = { applyText: (text: string) => text, stylePrefix: quoteStylePrefix };
  const renderedQuoteLines: string[] = [];
  for (let i = 0; i < quoteTokens.length; i++) {
    const out = md.renderToken(quoteTokens[i], quoteContentWidth, quoteTokens[i + 1]?.type, quoteInlineStyleContext);
    for (const row of out) renderedQuoteLines.push(row);
  }
  while (renderedQuoteLines.length > 0 && renderedQuoteLines[renderedQuoteLines.length - 1] === "") {
    renderedQuoteLines.pop();
  }
  for (const quoteLine of renderedQuoteLines) {
    const styledLine = applyQuoteStyle(quoteLine);
    const group = wrapLogicalLines([styledLine], quoteContentWidth, utils);
    if (!group) return null;
    for (let j = 0; j < group.rows.length; j++) {
      const isContinuation = j > 0;
      rows.push(md.theme.quoteBorder("│ ") + group.rows[j]);
      joins.push(group.joins[j] ?? null);
      contPrefixes.push(isContinuation ? "│ " : undefined);
    }
  }
  if (nextTokenType && nextTokenType !== "space") {
    rows.push("");
    joins.push(null);
    contPrefixes.push(undefined);
  }
  return { rows, joins, contPrefixes };
}

function borderLine(widths: number[], left: string, join: string, right: string): string {
  return `${left}─${widths.map((w) => "─".repeat(w)).join(join)}─${right}`;
}

/**
 * Build a TableGrid from wrapCellText captures plus the actual rendered lines.
 * Returns the grid, the source row index per rendered content line (null for
 * border lines) or null when anything does not match.
 */
function buildTable(
  token: any,
  captures: CellCapture[],
  stripRows: string[],
  contentIdx: number[],
  leftMarginWidth: number,
  utils: TuiUtils,
): { grid: TableGrid; lineSourceRows: Array<number | null> } | null {
  const n = token.header.length;
  if (n === 0) return null;
  if (captures.length !== n * (token.rows.length + 1)) { debugLog("table: unexpected wrapCellText captures"); return null; }
  const columnWidths: number[] = [];
  for (let k = 0; k < n; k++) columnWidths.push(captures[k].maxWidth);
  for (let r = 0; r <= token.rows.length; r++) {
    for (let k = 0; k < n; k++) {
      if (captures[r * n + k].maxWidth !== columnWidths[k]) { debugLog("table: column width drifted"); return null; }
    }
  }
  const columns: Array<{ start: number; width: number }> = [];
  let x = leftMarginWidth + 2;
  for (let k = 0; k < n; k++) {
    columns.push({ start: x, width: columnWidths[k] });
    x += columnWidths[k] + 3;
  }
  const grid: TableGrid = {
    columns,
    rows: [],
  };
  for (let r = 0; r <= token.rows.length; r++) {
    const cells: string[] = [];
    for (let k = 0; k < n; k++) {
      cells.push(utils.stripTerminalSequences(captures[r * n + k].text).trimEnd());
    }
    grid.rows.push({ cells });
  }
  const headerCount = Math.max(...captures.slice(0, n).map((c) => c.lines.length));
  const rowCount: number[] = [];
  for (let r = 1; r <= token.rows.length; r++) {
    rowCount.push(Math.max(...captures.slice(r * n, r * n + n).map((c) => c.lines.length)));
  }
  const expectedContentLines = headerCount + rowCount.reduce((a, b) => a + b, 0) + token.rows.length + 2;
  if (contentIdx.length !== expectedContentLines) { debugLog("table: unexpected content line count"); return null; }

  const lineSourceRows: Array<number | null> = [];
  let v = 0;
  // One entry per expected content line, in render order.
  const expectedLines: Array<{ border?: string; sourceRow?: number }> = [];
  expectedLines.push({ border: borderLine(columnWidths, "┌", "─┬─", "┐") });
  for (let h = 0; h < headerCount; h++) expectedLines.push({ sourceRow: 0 });
  expectedLines.push({ border: borderLine(columnWidths, "├", "─┼─", "┤") });
  for (let r = 1; r <= token.rows.length; r++) {
    for (let h = 0; h < rowCount[r - 1]; h++) expectedLines.push({ sourceRow: r });
    if (r < token.rows.length) expectedLines.push({ border: borderLine(columnWidths, "├", "─┼─", "┤") });
  }
  expectedLines.push({ border: borderLine(columnWidths, "└", "─┴─", "┘") });

  for (let i = 0; i < expectedLines.length; i++) {
    const expected = expectedLines[i];
    const stripped = stripRows[contentIdx[v]];
    // Rows carry the left margin; borders and cell parsing work on the rest.
    const withoutMargin = stripped.slice(leftMarginWidth);
    if (expected.border !== undefined) {
      if (withoutMargin !== expected.border) {
        debugLog("table: border mismatch");
        return null;
      }
      lineSourceRows[contentIdx[v]] = null;
    } else {
      // Content row: must parse into n columns of the expected widths.
      const match = /^│ (.*) │$/s.exec(withoutMargin);
      if (!match) { debugLog("bt: cell row regex fail", JSON.stringify(withoutMargin)); return null; }
      const parts = match[1].split(" │ ");
      if (parts.length !== n) { debugLog("bt: parts count", parts.length); return null; }
      for (let k = 0; k < n; k++) {
        if (utils.visibleWidth(parts[k]) !== columnWidths[k]) {
          debugLog("bt: width mismatch", k, utils.visibleWidth(parts[k]), columnWidths[k]);
          return null;
        }
      }
      lineSourceRows[contentIdx[v]] = expected.sourceRow ?? null;
    }
    v += 1;
  }
  return { grid, lineSourceRows };
}

function recordPairs(
  record: ProvenanceRecord,
  owner: object,
  keys: string[],
  joins: Array<string | null>,
  contPrefixes: Array<string | undefined>,
  keysByIndex: Array<number | undefined>,
  headPrefix: string,
): void {
  for (let i = 0; i < joins.length; i++) {
    const joiner = joins[i];
    const a = keysByIndex[i];
    const b = keysByIndex[i + 1];
    if (joiner === null || joiner === undefined || a === undefined || b === undefined) continue;
    if (keys[a] === "" || keys[b] === "") continue;
    record.put(owner, keys[a], {
      kind: "pair",
      joiner,
      headPrefix,
      contPrefix: contPrefixes[i + 1] ?? "",
      nextKey: keys[b],
    });
  }
}

function debugLog(...parts: unknown[]): void {
  if (process.env.PI_TRUE_COPY_DEBUG) console.error("[pi-true-copy]", ...parts);
}

/**
 * Record a "line" entry for every rendered row that is not a soft-wrap pair
 * head, so a copy starting at the row beginning can drop its decoration
 * (padding margin, list continuation indent, quote border).
 */
function recordLineEntries(
  record: ProvenanceRecord,
  owner: object,
  keys: string[],
  joins: Array<string | null>,
  contPrefixes: Array<string | undefined>,
  keysByIndex: Array<number | undefined>,
  leftMargin: string,
): void {
  for (let i = 0; i < keysByIndex.length; i++) {
    const a = keysByIndex[i];
    if (a === undefined) continue;
    if (joins[i] !== null && joins[i] !== undefined) continue; // pair head: covered by the pair entry
    const prefix = i > 0 && joins[i - 1] !== null && joins[i - 1] !== undefined
      ? (contPrefixes[i] ?? leftMargin)
      : leftMargin;
    record.put(owner, keys[a], { kind: "line", prefix });
  }
}

function recordMarkdownBlock(
  md: any,
  record: ProvenanceRecord,
  utils: TuiUtils,
  block: any,
  token: any,
  nextTokenType: any,
  width: number,
  contentWidth: number,
  captures: CellCapture[],
): void {
  const rows = block?.lines;
  if (!Array.isArray(rows) || rows.length === 0) return;
  const stripRows = rows.map((row: unknown) =>
    typeof row === "string" ? utils.stripTerminalSequences(row).trimEnd() : String(row),
  );
  const contentIdx: number[] = [];
  for (let i = 0; i < stripRows.length; i++) {
    if (stripRows[i] !== "") contentIdx.push(i);
  }
  if (contentIdx.length === 0) return;
  record.retractOwner(block);

  if (token.type === "table") {
    const built = buildTable(token, captures, stripRows, contentIdx, md.paddingX ?? 0, utils);
    if (!built) {
      debugLog("table not recorded: render does not match the captured grid");
      return;
    }
    for (const idx of contentIdx) {
      const sourceRow = built.lineSourceRows[idx];
      record.put(
        block,
        stripRows[idx],
        sourceRow === null
          ? { kind: "tableBorder", table: built.grid }
          : { kind: "tableRow", table: built.grid, sourceRow },
      );
    }
    return;
  }

  let derived: Derived | null = null;
  switch (token.type) {
    case "paragraph":
    case "heading":
    case "text":
    case "code": {
      const tokenLines = md.renderToken(token, contentWidth, nextTokenType);
      derived = wrapLogicalLines(tokenLines, contentWidth, utils);
      break;
    }
    case "list": {
      derived = deriveListRows(md, token, 0, contentWidth, undefined, utils);
      break;
    }
    case "blockquote": {
      derived = deriveQuoteRows(md, token, contentWidth, nextTokenType, undefined, utils);
      break;
    }
    default:
      return; // html, hr, latexBlock, space, images: leave pi's copy unchanged
  }
  if (!derived) {
    return;
  }

  const leftMargin = repeatSpaces(md.paddingX ?? 0);
  const keys: string[] = [];
  const keysByIndex: Array<number | undefined> = [];
  for (let i = 0; i < derived.rows.length; i++) {
    const key = utils.stripTerminalSequences(leftMargin + derived.rows[i]).trimEnd();
    if (i >= rows.length || key !== stripRows[i]) {
      debugLog("derivation mismatch, block not recorded:", token.type, "row", i);
      return; // verification gate
    }
    if (key === "") {
      keysByIndex.push(undefined);
    } else {
      keys.push(key);
      keysByIndex.push(keys.length - 1);
    }
  }
  if (derived.rows.length !== rows.length) return;
  // Plain tokens carry only the margin as decoration; lists and blockquotes
  // provide their own continuation prefixes.
  const contPrefixes =
    token.type === "list" || token.type === "blockquote"
      ? derived.contPrefixes.map((prefix) => (prefix === undefined ? undefined : leftMargin + prefix))
      : derived.rows.map((_, index) => (index > 0 && derived.joins[index - 1] !== null ? leftMargin : undefined));
  recordPairs(record, block, keys, derived.joins, contPrefixes, keysByIndex, leftMargin);
  recordLineEntries(record, block, keys, derived.joins, contPrefixes, keysByIndex, leftMargin);
}

export function installMarkdownHooks(
  classes: HostClasses,
  record: ProvenanceRecord,
  utils: TuiUtils,
): void {
  const proto = classes.Markdown.prototype;
  let capturing = false;
  let captures: CellCapture[] = [];

  patch(proto, "wrapCellText", (original) => function (this: any, ...args: any[]) {
    const lines = original.apply(this, args);
    if (capturing) {
      captures.push({ text: args[0], maxWidth: args[1], lines: lines.slice() });
    }
    return lines;
  });

  patch(proto, "renderBlock", (original) => function (this: any, ...args: any[]) {
    const [block, token, nextTokenType, width, contentWidth] = args;
    const wasCapturing = capturing;
    const previousCaptures = captures;
    capturing = token?.type === "table";
    captures = [];
    try {
      return original.apply(this, args);
    } finally {
      capturing = wasCapturing;
      const taken = captures;
      captures = previousCaptures;
      try {
        recordMarkdownBlock(this, record, utils, block, token, nextTokenType, width, contentWidth, taken);
      } catch {
        // Failure policy: never break pi's rendering; leave copy unchanged.
      }
    }
  });
}
