/**
 * Loads the pi-tui classes and utils the extension hooks.
 *
 * pi maps the bare specifiers "@earendil-works/pi-tui" and
 * "@earendil-works/pi-coding-agent" to its own copies, "so extensions share
 * Pi's classes and registries" (docs/extensions.md, "Available Imports"). That
 * is the only lookup here: no `which pi`, no install-root guessing, no deep
 * `dist/` imports. Wherever pi keeps its files (npm global, the release
 * directory under `~/.pi/agent/install/releases/<version>`, a checkout), the
 * classes we patch are the classes pi instantiates; outside pi, the same
 * specifiers resolve to the devDependency, which is the same mechanism the
 * tests exercise.
 *
 * Only what pi-tui's index exports is usable (checked against 1.9.0):
 * Markdown, Text, Editor, TuiAltScreen, and the utils wrapTextWithAnsi,
 * stripTerminalSequences, visibleWidth. Anything else lives behind a deep
 * import and is off limits — the hooks derive what they need from what the
 * public surface returns.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface TuiUtils {
  wrapTextWithAnsi(text: string, width: number): string[];
  stripTerminalSequences(str: string): string;
  visibleWidth(str: string): number;
}

export interface HostClasses {
  Markdown: any;
  Text: any;
  Editor: any;
  TuiAltScreen: any;
  Container: any;
  VStack: any;
  ScrollView: any;
}

export interface Host {
  classes: HostClasses;
  utils: TuiUtils;
}

/** Version reported when pi exposes no version through its public API. */
export const UNKNOWN_VERSION = "unknown";

let cached: Host | undefined;
let cachedFailure: string | undefined;
let cachedVersion: string | undefined;

/** Load the host modules once per process. Throws when pi-tui is unreachable. */
export async function loadHost(): Promise<Host> {
  if (cached) return cached;
  if (cachedFailure) throw new Error(cachedFailure);
  try {
    const classes = (await import("@earendil-works/pi-tui")) as unknown as HostClasses & TuiUtils;
    cached = {
      classes: {
        Markdown: classes.Markdown,
        Text: classes.Text,
        Editor: classes.Editor,
        TuiAltScreen: classes.TuiAltScreen,
        Container: classes.Container,
        VStack: classes.VStack,
        ScrollView: classes.ScrollView,
      },
      utils: {
        wrapTextWithAnsi: classes.wrapTextWithAnsi,
        stripTerminalSequences: classes.stripTerminalSequences,
        visibleWidth: classes.visibleWidth,
      },
    };
    return cached;
  } catch (error) {
    cachedFailure = `pi-true-copy: cannot load @earendil-works/pi-tui (${
      error instanceof Error ? error.message : String(error)
    })`;
    throw new Error(cachedFailure);
  }
}

/** Test-only: forget the cached host and version. */
export function resetHostCache(): void {
  cached = undefined;
  cachedFailure = undefined;
  cachedVersion = undefined;
}

/**
 * pi's version from its public API (`VERSION`, re-exported by
 * @earendil-works/pi-coding-agent), as the bare specifier pi maps to its own
 * copy. Never from the filesystem; "unknown" when the export is missing.
 */
export async function piVersion(): Promise<string> {
  if (cachedVersion !== undefined) return cachedVersion;
  try {
    const mod = (await import("@earendil-works/pi-coding-agent")) as { VERSION?: unknown };
    const version = mod.VERSION;
    cachedVersion = typeof version === "string" && version !== "" ? version : UNKNOWN_VERSION;
  } catch {
    cachedVersion = UNKNOWN_VERSION;
  }
  return cachedVersion;
}
