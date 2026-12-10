/**
 * Small per-component memo for hook derivation, so cached render output does
 * not re-run the wrap analysis on every frame.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

interface MemoState {
  width: number;
  version: string;
  payload: any;
}

const memos = new WeakMap<object, MemoState>();

export function getMemo(
  component: object,
  width: number,
  version: string,
): { payload: any } | undefined {
  const state = memos.get(component);
  if (state && state.width === width && state.version === version) return { payload: state.payload };
  return undefined;
}

export function setMemo(component: object, width: number, version: string, payload: any): void {
  memos.set(component, { width, version, payload });
}
