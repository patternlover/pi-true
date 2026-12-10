/**
 * TSV assembly for table selections (DESIGN.md): covered source rows in render
 * order, covered columns left to right; rows joined with "\n", cells with "\t".
 */
import type { TableGrid } from "./record.ts";

export function assembleTsv(grid: TableGrid, rows: number[], columns: number[]): string {
  const lines: string[] = [];
  for (const rowIndex of rows) {
    const cells: string[] = [];
    for (const columnIndex of columns) {
      cells.push(grid.rows[rowIndex]?.cells[columnIndex] ?? "");
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}
