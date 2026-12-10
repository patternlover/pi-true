/**
 * Idempotent prototype patching (DESIGN.md failure policy): each patched
 * function carries a marker pointing at the original; patching an already
 * patched member is a no-op and unpatch restores the original.
 */
const PATCHED = Symbol.for("pi-true-copy.patched");

/* eslint-disable @typescript-eslint/no-explicit-any */

export type Target = Record<string, any>;

export function isPatched(target: Target, name: string): boolean {
  const current = target[name];
  return typeof current === "function" && current[PATCHED] !== undefined;
}

export function patch(target: Target, name: string, build: (original: any) => any): void {
  const original = target[name];
  if (typeof original !== "function") {
    throw new Error(`pi-true-copy: ${String(name)} is not a function`);
  }
  if (original[PATCHED] !== undefined) return; // idempotent
  const replacement = build(original);
  replacement[PATCHED] = original;
  target[name] = replacement;
}

export function unpatch(target: Target, name: string): void {
  const current = target[name];
  if (typeof current === "function" && current[PATCHED] !== undefined) {
    target[name] = current[PATCHED];
  }
}
