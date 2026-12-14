/**
 * The host every feature of pi-true receives from the single extension entry
 * point: clipboard, theme colors, warnings, the terminal cursor and the
 * preferences. A feature never registers its own pi.on handlers for these
 * shared concerns, so several features stay one extension.
 */
import { copyToClipboard, VERSION, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { BarCursor } from "./shared/cursor.ts";
import { type Style, styleFromTheme } from "./shared/style.ts";
import { loadSettings, saveSettings, type Settings } from "./settings.ts";

/** pi's version from its public API (`VERSION`, re-exported by pi-coding-agent). */
export const PI_VERSION = typeof VERSION === "string" && VERSION !== "" ? VERSION : "unknown";

/** This package's version, read once from its own package.json. */
export const PI_TRUE_VERSION = readOwnVersion();

function readOwnVersion(): string {
  try {
    const url = new URL("../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(url, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version !== "" ? parsed.version : "unknown";
  } catch {
    return "unknown";
  }
}

export interface Host {
  readonly pi: ExtensionAPI;
  /** pi's version, for warnings and the /true menu. */
  readonly version: string;
  copy(text: string): Promise<void>;
  style(): Style;
  warn(message: string): void;
  /** The terminal cursor as a thin bar in the theme accent; one per session, shared by features. */
  readonly cursor: BarCursor;
  /** Preferences of this session (`~/.pi/agent/pi-true.json`). */
  readonly settings: Settings;
  readonly settingsFile: string;
  /** Write the preferences back, atomically. */
  save(): void;
}

export interface HostOptions {
  settings?: Settings;
  settingsFile: string;
}

export function createHost(pi: ExtensionAPI, ctx: ExtensionContext, options: HostOptions): Host {
  const warn = (message: string) => ctx.ui.notify(`pi-true: ${message}`, "warning");
  const settings = options.settings ?? loadSettings(options.settingsFile);
  return {
    pi,
    version: PI_VERSION,
    warn,
    copy: (text) => copyToClipboard(text).catch(() => warn("clipboard unavailable")),
    style: () => styleFromTheme(ctx.ui.theme as any),
    cursor: new BarCursor(),
    settings,
    settingsFile: options.settingsFile,
    save: () => {
      try {
        saveSettings(options.settingsFile, settings);
      } catch (error) {
        warn(`cannot write ${options.settingsFile} (${(error as Error).message})`);
      }
    },
  };
}

/** Names in `names` that `obj` does not have at runtime. Features refuse a pi they do not know. */
export function missingMembers(obj: unknown, names: string[]): string[] {
  const o = obj as Record<string, unknown>;
  return names.filter((k) => !(k in o) || o[k] === undefined);
}
