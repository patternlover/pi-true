/**
 * Install: verify every hook target exists with the expected shape (DESIGN.md
 * failure policy), then patch all-or-nothing. On any failure nothing is
 * patched and the caller shows ONE warning. Uninstall restores the originals.
 */
import {
  loadHost,
  loadedSurface,
  piVersion,
  surfaceFailure,
  UNKNOWN_VERSION,
  type PiSurface,
} from "./surface.ts";
import { ProvenanceRecord } from "./record.ts";
import { isPatched, patch, unpatch, type Target } from "./patch.ts";
import { installMarkdownHooks } from "./hooks/markdown.ts";
import { installTextHooks } from "./hooks/text.ts";
import { installEditorHooks } from "./hooks/editor.ts";
import { installAltScreenHooks } from "./hooks/altscreen.ts";

export interface InstallResult {
  ok: boolean;
  /** When not ok: what did not match. */
  reason?: string;
  /** pi version, used by the warning message. */
  version: string;
}

/**
 * True when `tui` is an instance of the TuiAltScreen class this process
 * patched, i.e. when the code pi runs is the code we hook. False means the
 * patches sit on a class pi never instantiates (another copy of pi-tui, or a
 * non-fullscreen TUI): copy would stay unchanged, silently.
 */
export async function isPatchedTui(tui: unknown): Promise<boolean> {
  const host = await loadHost();
  return typeof host.classes.TuiAltScreen === "function" && tui instanceof host.classes.TuiAltScreen;
}

export const WARNING_PREFIX = "pi-true";

export function warningMessage(result: InstallResult): string {
  return `${WARNING_PREFIX}: pi ${result.version} not supported, copy unchanged`;
}

let installed: { record: ProvenanceRecord; patches: Array<[Target, string]> } | undefined;

interface TargetSpec {
  className: string;
  proto: object;
  methods: Array<[name: string, arity: number]>;
}

export interface TargetProblem {
  /** The member as the menu and the warning name it: `Text.prototype.render`. */
  member: string;
  /** The full sentence the failure policy prints. */
  detail: string;
}

function specsOf(surface: PiSurface): TargetSpec[] {
  const { classes } = surface;
  return [
    {
      className: "Markdown",
      proto: classes.Markdown.prototype,
      methods: [
        ["renderBlock", 5],
        ["renderToken", 4],
        ["renderList", 4],
        ["renderTable", 4],
        ["wrapCellText", 2],
        ["getStylePrefix", 1],
      ],
    },
    { className: "Text", proto: classes.Text.prototype, methods: [["render", 1]] },
    {
      className: "Editor",
      proto: classes.Editor.prototype,
      methods: [
        ["render", 1],
        ["layoutText", 1],
      ],
    },
    {
      className: "TuiAltScreen",
      proto: classes.TuiAltScreen.prototype,
      methods: [
        ["getActiveSelectionText", 0],
        ["getSelectionBounds", 0],
        ["getSelectionColumns", 3],
        ["getSelectionSourceLine", 1],
        ["getWordSelection", 1],
        ["getLineSelection", 1],
      ],
    },
  ];
}

/** Every target this pi does not have with the expected shape. */
function targetProblems(surface: PiSurface): TargetProblem[] {
  const problems: TargetProblem[] = [];
  for (const name of ["Markdown", "Text", "Editor", "TuiAltScreen"] as const) {
    if (typeof surface.classes[name] !== "function") {
      problems.push({ member: name, detail: `@earendil-works/pi-tui ${name} missing` });
    }
  }
  for (const spec of specsOf(surface)) {
    if (typeof (surface.classes as unknown as Record<string, unknown>)[spec.className] !== "function") continue;
    for (const [name, arity] of spec.methods) {
      const member = `${spec.className}.prototype.${name}`;
      const fn = (spec.proto as Record<string, unknown>)[name];
      if (typeof fn !== "function") {
        problems.push({ member, detail: `${member} missing` });
      } else if ((fn as (...args: unknown[]) => unknown).length !== arity) {
        problems.push({ member, detail: `${member} arity changed (expected ${arity})` });
      }
    }
  }
  for (const [name, fn] of Object.entries(surface.utils) as Array<[string, unknown]>) {
    if (typeof fn !== "function") problems.push({ member: name, detail: `pi-tui util ${name} missing` });
  }
  return problems;
}

/**
 * The copy feature's probe: members of this pi the hooks need and do not find.
 * Synchronous by contract; the entry point awaits loadHost() before probing, so
 * a failed import is reported here instead of throwing.
 */
export function probeCopy(): string[] {
  const surface = loadedSurface();
  if (!surface) return [surfaceFailure() ?? "@earendil-works/pi-tui"];
  return targetProblems(surface).map((problem) => problem.member);
}

/** The full failure sentence for the first broken target, or null when all match. */
export function verifyTargets(surface: PiSurface): string | null {
  return targetProblems(surface)[0]?.detail ?? null;
}

/**
 * Verify every target and install all hooks, or nothing. Safe to call again
 * while installed (no-op). Idempotent on prototype level too: already patched
 * members are left alone.
 */
export async function installPiTrueCopy(): Promise<InstallResult> {
  if (installed) return { ok: true, version: cachedVersion };
  let surface: PiSurface;
  try {
    surface = await loadHost();
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      version: await piVersion(),
    };
  }
  const version = await piVersion();
  const failure = verifyTargets(surface);
  if (failure) {
    return { ok: false, reason: failure, version };
  }

  const record = new ProvenanceRecord();
  const patches: Array<[Target, string]> = [];
  const track = (proto: Target, name: string) => {
    if (isPatched(proto, name)) patches.push([proto, name]);
  };
  try {
    installMarkdownHooks(surface.classes, record, surface.utils);
    installMarkdownHooks(surface.classes, record, surface.utils);
    track(surface.classes.Markdown.prototype, "wrapCellText");
    track(surface.classes.Markdown.prototype, "renderBlock");
    installTextHooks(surface.classes, record, surface.utils);
    track(surface.classes.Text.prototype, "render");
    installEditorHooks(surface.classes, record, surface.utils);
    track(surface.classes.Editor.prototype, "render");
    track(surface.classes.Editor.prototype, "layoutText");
    installAltScreenHooks(surface.classes, record, surface.utils);
    for (const name of ["getActiveSelectionText", "getSelectionColumns", "getSelectionBounds", "getWordSelection", "getLineSelection"]) {
      track(surface.classes.TuiAltScreen.prototype, name);
    }
  } catch (error) {
    // All-or-nothing: remove anything that got applied.
    for (const [target, name] of patches.reverse()) unpatch(target, name);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      version,
    };
  }
  cachedVersion = version;
  installed = { record, patches };
  return { ok: true, version };
}

let cachedVersion = UNKNOWN_VERSION;

export function uninstallPiTrueCopy(): void {
  if (!installed) return;
  for (const [target, name] of installed.patches) {
    unpatch(target, name);
  }
  installed.record.clear();
  installed = undefined;
}

/** The live record (for tests and diagnostics); undefined when not installed. */
export function getRecord(): ProvenanceRecord | undefined {
  return installed?.record;
}
