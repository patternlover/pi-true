/**
 * Provenance record: what pi rendered, keyed by the text pi would copy for a row.
 *
 * Key: the rendered row as pi copies it — terminal sequences stripped, trailing
 * whitespace trimmed (see DESIGN.md). Entries are stored in a bounded LRU so the
 * record cannot grow without limit. Each entry is owned by the render site that
 * recorded it; re-recording an owner first retracts its previous entries so the
 * record always reflects the latest render.
 */

export interface TableGrid {
  /** Column x-ranges in content-line coordinates (left margin included). */
  columns: Array<{ start: number; width: number }>;
  /** One entry per source row; index 0 is the header row. */
  rows: Array<{ cells: string[] }>;
}

export type Entry =
  /**
   * This row soft-wraps into the next row. `joiner` is the whitespace the
   * wrapper dropped. `headPrefix` is the decoration the group's first row
   * starts with (stripped when joining, e.g. the padding margin);
   * `contPrefix` is decoration to strip from the next row (list indents,
   * quote borders, margins). `nextKey` is the row text the pair was recorded
   * with, checked at resolve time so a different following row does not join.
   */
  | { kind: "pair"; joiner: string; headPrefix: string; contPrefix: string; nextKey: string }
  /**
   * A rendered row with a known visible prefix (padding margin, list indent,
   * quote border). Recorded for standalone rows so a copy that starts at the
   * row beginning can drop the prefix.
   */
  | { kind: "line"; prefix: string }
  /** A content row of a table; `sourceRow` indexes TableGrid.rows (0 = header). */
  | { kind: "tableRow"; table: TableGrid; sourceRow: number }
  /** A border/separator row of a table (not a cell row). */
  | { kind: "tableBorder"; table: TableGrid };

export const DEFAULT_CAPACITY = 4096;

interface Owned {
  entry: Entry;
  owner: object;
}

export class ProvenanceRecord {
  private entries = new Map<string, Owned>();
  private owners = new WeakMap<object, Set<string>>();
  private capacity: number;

  constructor(capacity: number = DEFAULT_CAPACITY) {
    this.capacity = Math.max(1, capacity);
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * Record `entry` for `key` on behalf of `owner`. Re-recording an owner
   * (a re-render) retracts its previous entries first — call retractOwner()
   * explicitly when an owner refreshes in several steps.
   */
  put(owner: object, key: string, entry: Entry): void {
    if (key === "") return;
    this.retractKey(key);
    const owned: Owned = { entry, owner };
    this.entries.set(key, owned);
    let keys = this.owners.get(owner);
    if (!keys) {
      keys = new Set();
      this.owners.set(owner, keys);
    }
    keys.add(key);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.retractKey(oldest);
    }
  }

  /** Retract every entry recorded by `owner` (e.g. before a full re-render). */
  retractOwner(owner: object): void {
    const keys = this.owners.get(owner);
    if (!keys) return;
    for (const key of keys) {
      const owned = this.entries.get(key);
      if (owned && owned.owner === owner) this.entries.delete(key);
    }
    this.owners.delete(owner);
  }

  get(key: string): Entry | undefined {
    return this.entries.get(key)?.entry;
  }

  /**
   * Every recorded key, least recently recorded first. The clipboard watcher
   * needs the whole set: a partial row (a selection that started or ended
   * mid-row) is found by suffix/prefix, not by an exact key.
   */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  clear(): void {
    this.entries.clear();
    this.owners = new WeakMap();
  }

  private retractKey(key: string): void {
    const owned = this.entries.get(key);
    if (!owned) return;
    this.dropOwnership(owned.owner, key);
    this.entries.delete(key);
  }

  private dropOwnership(owner: object, key: string): void {
    const keys = this.owners.get(owner);
    if (keys) {
      keys.delete(key);
      if (keys.size === 0) this.owners.delete(owner);
    }
  }
}
