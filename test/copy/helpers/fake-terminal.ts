/** Fake terminal for integration tests (pi-tui Terminal interface). */
export class FakeTerminal {
  columns: number;
  rows: number;
  written: string[] = [];
  onInput: ((data: string) => void) | null = null;
  onResize: (() => void) | null = null;

  constructor(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.onInput = onInput;
    this.onResize = onResize;
  }

  stop(): void {}

  write(data: string): void {
    this.written.push(data);
  }

  get kittyProtocolActive(): boolean {
    return false;
  }

  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  setProgramStatus(): void {}
  drainInput(): Promise<void> {
    return Promise.resolve();
  }

  feed(data: string): void {
    this.onInput?.(data);
  }

  /** SGR mouse press (left button). */
  press(x: number, y: number): void {
    this.feed(`\x1b[<0;${x + 1};${y + 1}M`);
  }

  /** SGR mouse motion with button held (drag). */
  drag(x: number, y: number): void {
    this.feed(`\x1b[<32;${x + 1};${y + 1}M`);
  }

  /** SGR mouse release. */
  release(x: number, y: number): void {
    this.feed(`\x1b[<0;${x + 1};${y + 1}m`);
  }

  /** One press/release at the same point: a click (repeat for double and triple). */
  click(x: number, y: number): void {
    this.press(x, y);
    this.release(x, y);
  }
}
