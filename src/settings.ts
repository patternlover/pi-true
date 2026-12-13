/**
 * Preferences of pi-true: `~/.pi/agent/pi-true.json`
 *
 *     { "features": { "copy": true, "edit": true } }
 *
 * Every feature is on by default. A missing file, unreadable JSON, or a value
 * that is not a boolean falls back to the default for that feature; unknown
 * keys are dropped. Writes are atomic (a temporary file next to the target,
 * then a rename), so a crash never leaves a half-written file behind.
 */
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type FeatureName = "copy" | "edit";

export const FEATURE_NAMES: readonly FeatureName[] = ["copy", "edit"];

export interface Settings {
  features: Record<FeatureName, boolean>;
}

export const DEFAULT_SETTINGS: Settings = { features: { copy: true, edit: true } };

/** pi's agent directory; `~/.pi/agent` when pi exposes none. */
export function piAgentDir(): string {
  try {
    const dir = getAgentDir();
    if (typeof dir === "string" && dir !== "") return dir;
  } catch {
    // older pi without the export: same default path
  }
  return join(homedir(), ".pi", "agent");
}

/** Path of the preferences file, injectable so tests never touch the real one. */
export function settingsFile(agentDir: string = piAgentDir()): string {
  return join(agentDir, "pi-true.json");
}

export function defaultSettings(): Settings {
  return { features: { ...DEFAULT_SETTINGS.features } };
}

/** Read the preferences; anything unusable yields the defaults. */
export function loadSettings(file: string): Settings {
  const settings = defaultSettings();
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return settings;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return settings;
  }
  const features = (parsed as { features?: unknown } | null)?.features;
  if (!features || typeof features !== "object") return settings;
  for (const name of FEATURE_NAMES) {
    const value = (features as Record<string, unknown>)[name];
    if (typeof value === "boolean") settings.features[name] = value;
  }
  return settings;
}

/** Write the preferences atomically. Throws when the file cannot be written. */
export function saveSettings(file: string, settings: Settings): void {
  const body = `${JSON.stringify({ features: settings.features }, null, 2)}\n`;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, body, "utf8");
    renameSync(tmp, file);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // nothing left to clean up
    }
    throw error;
  }
}
