/**
 * The contract every feature of pi-true implements. A feature owns one folder
 * under `src/features/`, and `FEATURES` in the entry point lists them.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Host } from "../host.ts";
import type { FeatureName } from "../settings.ts";

/**
 * How far a feature reaches into pi:
 * - `2`: pi's public API only (`ctx.ui`, documented types);
 * - `3`: classes pi-tui exports, used as they are;
 * - `4`: private members of pi-tui classes (instance fields, prototype methods,
 *   their arity), which a pi release may change without a major version.
 */
export type FeatureLevel = 2 | 3 | 4;

export interface Feature {
  name: FeatureName;
  /** One word for the menu and the docs. */
  title: string;
  /** One line: what it does. */
  description: string;
  level: FeatureLevel;
  /**
   * Members of this pi the feature needs and does not find, as
   * `Class.prototype.member` (empty = supported). A non-empty probe leaves the
   * feature off with one warning and the others running.
   */
  probe(): string[];
  /**
   * Extra detail for the menu's status line while the feature runs, e.g. the
   * copy mode (`regular mode: clipboard watcher, osascript`). Undefined means
   * the plain `active`.
   */
  note?(): string | undefined;
  start(host: Host, ctx: ExtensionContext): void | Promise<void>;
  /** Undo what start() changed outside pi's own state. Must be idempotent. */
  stop(host: Host): void;
}
