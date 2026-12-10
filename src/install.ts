/**
 * Install: verify every hook target exists with the expected shape (DESIGN.md
 * failure policy), then patch all-or-nothing. On any failure nothing is
 * patched and the caller shows ONE warning. Uninstall restores the originals.
 */
import { loadHost, piVersion, UNKNOWN_VERSION, type Host } from "./host.ts";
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

export const WARNING_PREFIX = "pi-true-copy";

export function warningMessage(result: InstallResult): string {
  return `${WARNING_PREFIX}: pi ${result.version} not supported, copy unchanged`;
}

let installed: { record: ProvenanceRecord; patches: Array<[Target, string]> } | undefined;

interface TargetSpec {
  className: string;
  proto: object;
  methods: Array<[name: string, arity: number]>;
}

export function verifyTargets(host: Host): string | null {
  const { classes, utils } = host;
  for (const name of ["Markdown", "Text", "Editor", "TuiAltScreen"] as const) {
    if (typeof classes[name] !== "function") return `@earendil-works/pi-tui ${name} missing`;
  }
  const specs: TargetSpec[] = [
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
  for (const spec of specs) {
    for (const [name, arity] of spec.methods) {
      const fn = (spec.proto as Record<string, unknown>)[name];
      if (typeof fn !== "function") {
        return `${spec.className}.prototype.${name} missing`;
      }
      if ((fn as (...args: unknown[]) => unknown).length !== arity) {
        return `${spec.className}.prototype.${name} arity changed (expected ${arity})`;
      }
    }
  }
  for (const [name, fn] of Object.entries(utils) as Array<[string, unknown]>) {
    if (typeof fn !== "function") return `pi-tui util ${name} missing`;
  }
  return null;
}

/**
 * Verify every target and install all hooks, or nothing. Safe to call again
 * while installed (no-op). Idempotent on prototype level too: already patched
 * members are left alone.
 */
export async function installPiTrueCopy(): Promise<InstallResult> {
  if (installed) return { ok: true, version: cachedVersion };
  let host: Host;
  try {
    host = await loadHost();
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      version: await piVersion(),
    };
  }
  const version = await piVersion();
  const failure = verifyTargets(host);
  if (failure) {
    return { ok: false, reason: failure, version };
  }

  const record = new ProvenanceRecord();
  const patches: Array<[Target, string]> = [];
  const track = (proto: Target, name: string) => {
    if (isPatched(proto, name)) patches.push([proto, name]);
  };
  try {
    installMarkdownHooks(host.classes, record, host.utils);
    track(host.classes.Markdown.prototype, "wrapCellText");
    track(host.classes.Markdown.prototype, "renderBlock");
    installTextHooks(host.classes, record, host.utils);
    track(host.classes.Text.prototype, "render");
    installEditorHooks(host.classes, record, host.utils);
    track(host.classes.Editor.prototype, "render");
    track(host.classes.Editor.prototype, "layoutText");
    installAltScreenHooks(host.classes, record, host.utils);
    for (const name of ["getActiveSelectionText", "getSelectionColumns", "getSelectionBounds", "getWordSelection", "getLineSelection"]) {
      track(host.classes.TuiAltScreen.prototype, name);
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
