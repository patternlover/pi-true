/**
 * Locates the installed pi (and its @earendil-works/pi-tui) and loads the modules
 * the extension hooks. Priority:
 *   1. PI_TRUE_COPY_PI_ROOT environment variable (tests point it at a specific install)
 *   2. the pi binary on PATH, resolved to its package root (same install pi runs from)
 *   3. the bare specifier "@earendil-works/pi-tui" (pi's extension module mapping,
 *      or a local node_modules in development)
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export interface TuiUtils {
  wrapTextWithAnsi(text: string, width: number): string[];
  stripTerminalSequences(str: string): string;
  visibleWidth(str: string): number;
  wordWrapLine(
    line: string,
    maxWidth: number,
    preSegmented?: ArrayLike<{ segment: string; index: number; isWordLike?: boolean }>,
  ): Array<{ text: string; startIndex: number; endIndex: number }>;
  getScrollViewBox(frame: unknown, scrollView: unknown): { scrollContentLines?: string[] } | undefined;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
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
  /** Absolute path of the @earendil-works/pi-coding-agent package root. */
  piRoot: string;
}

let cached: Host | undefined;
let cachedFailure: string | undefined;

function piRootCandidates(): string[] {
  const candidates: string[] = [];
  const fromEnv = process.env.PI_TRUE_COPY_PI_ROOT;
  if (fromEnv) candidates.push(fromEnv);
  try {
    const piPath = execFileSync("which", ["pi"], { encoding: "utf8" }).trim();
    if (piPath) {
      const real = realpathSync(piPath);
      const marker = "/node_modules/@earendil-works/pi-coding-agent";
      const index = real.indexOf(marker);
      if (index >= 0) candidates.push(real.slice(0, index + marker.length));
    }
  } catch {
    // `which` unavailable or pi not on PATH; fall through.
  }
  return candidates;
}

async function importFromRoot(root: string): Promise<Host> {
  const tuiRoot = `${root}/node_modules/@earendil-works/pi-tui/dist`;
  const classes = (await import(pathToFileURL(`${tuiRoot}/index.js`).href)) as HostClasses;
  const layout = (await import(pathToFileURL(`${tuiRoot}/layout.js`).href)) as any;
  const editorModule = (await import(pathToFileURL(`${tuiRoot}/components/editor.js`).href)) as any;
  const utils = (await import(pathToFileURL(`${tuiRoot}/utils.js`).href)) as any;
  return {
    classes,
    utils: {
      wrapTextWithAnsi: utils.wrapTextWithAnsi,
      stripTerminalSequences: utils.stripTerminalSequences,
      visibleWidth: utils.visibleWidth,
      wordWrapLine: editorModule.wordWrapLine,
      getScrollViewBox: layout.getScrollViewBox,
    },
    piRoot: root,
  };
}

async function importBare(): Promise<Host> {
  const classes = (await import("@earendil-works/pi-tui")) as HostClasses;
  const layout = (await import("@earendil-works/pi-tui/dist/layout.js")) as any;
  const editorModule = (await import("@earendil-works/pi-tui/dist/components/editor.js")) as any;
  const utils = (await import("@earendil-works/pi-tui/dist/utils.js")) as any;
  let piRoot = "";
  try {
    const agentPath = execFileSync("node", ["-p", "require.resolve('@earendil-works/pi-coding-agent/package.json')"], {
      encoding: "utf8",
    }).trim();
    piRoot = agentPath.replace(/\/package\.json$/, "");
  } catch {
    piRoot = "";
  }
  return {
    classes,
    utils: {
      wrapTextWithAnsi: utils.wrapTextWithAnsi,
      stripTerminalSequences: utils.stripTerminalSequences,
      visibleWidth: utils.visibleWidth,
      wordWrapLine: editorModule.wordWrapLine,
      getScrollViewBox: layout.getScrollViewBox,
    },
    piRoot,
  };
}

/** Load the host modules once per process. Throws when no usable pi-tui is found. */
export async function loadHost(): Promise<Host> {
  if (cached) return cached;
  if (cachedFailure) throw new Error(cachedFailure);
  const errors: string[] = [];
  for (const root of piRootCandidates()) {
    const tuiIndex = `${root}/node_modules/@earendil-works/pi-tui/dist/index.js`;
    try {
      if (!existsSync(tuiIndex)) throw new Error(`${tuiIndex} not found`);
      cached = await importFromRoot(root);
      return cached;
    } catch (error) {
      errors.push(`${root}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    cached = await importBare();
    if (!cached.piRoot) {
      try {
        cached.piRoot = realpathSync("/usr/local/lib/node_modules/@earendil-works/pi-coding-agent");
      } catch {
        // keep empty root; version lookup reports "unknown"
      }
    }
    return cached;
  } catch (error) {
    errors.push(`bare import: ${error instanceof Error ? error.message : String(error)}`);
  }
  cachedFailure = `pi-true-copy: cannot load @earendil-works/pi-tui (${errors.join("; ")})`;
  throw new Error(cachedFailure);
}

/** Test-only: forget the cached host so a test can point at another install. */
export function resetHostCache(): void {
  cached = undefined;
  cachedFailure = undefined;
}

/** Version of the pi install the host was loaded from, "unknown" when unavailable. */
export function piVersion(host: Host): string {
  try {
    const pkg = JSON.parse(readFileSync(`${host.piRoot}/package.json`, "utf8")) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}
