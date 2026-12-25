/**
 * Install: verify every hook target exists with the expected shape (DESIGN.md
 * failure policy), then patch all-or-nothing. On any failure nothing is
 * patched and the caller shows ONE warning. Uninstall restores the originals.
 *
 * Two modes (DESIGN.md, "Regular mode"):
 *
 * - fullscreen (`TuiAltScreen` is live): the render hooks plus the selection
 *   layer, exactly as before.
 * - regular (`TuiMainScreen` is live): only the render hooks. Copy there is
 *   the clipboard watcher's job (clipboard-watch.ts), so patching pi's
 *   selection members would hook a class pi never instantiates.
 *
 * The selection layer can be added or removed at runtime: `/settings` switches
 * the TUI mode in a running session, and the feature follows it.
 */
import {
  loadHost,
  loadedSurface,
  piVersion,
  surfaceFailure,
  UNKNOWN_VERSION,
  type PiSurface,
} from "./surface.ts";
import { DEFAULT_CAPACITY, ProvenanceRecord } from "./record.ts";
import { isPatched, patch, unpatch, type Target } from "./patch.ts";
import { installMarkdownHooks } from "./hooks/markdown.ts";
import { installTextHooks } from "./hooks/text.ts";
import { installEditorHooks } from "./hooks/editor.ts";
import { installAltScreenHooks } from "./hooks/altscreen.ts";

/** Rows kept in regular mode: scrollback rows stay copyable for the whole session. */
export const REGULAR_CAPACITY = 16384;

export interface InstallResult {
  ok: boolean;
  /** When not ok: what did not match. */
  reason?: string;
  /** pi version, used by the warning message. */
  version: string;
}

/** How copy works in the TUI pi is running. */
export type CopyMode = "fullscreen" | "regular" | "unknown";

export interface InstallOptions {
  /**
   * Live TUI mode. `fullscreen` installs the selection layer, `regular` only
   * the render hooks, `unknown` (no TUI: print/json/rpc) keeps the fullscreen
   * install so nothing changes there. Default: fullscreen.
   */
  mode?: CopyMode;
  /** Record capacity; regular mode defaults to REGULAR_CAPACITY. */
  capacity?: number;
  /** Called with the TUI of the first editor render (runtime mode detection). */
  onEditorTui?: (tui: unknown) => void;
}

/** The TUI mode this process classifies `tui` as, synchronously. */
export function tuiModeOf(tui: unknown): CopyMode | "unsupported" {
  const surface = loadedSurface();
  if (!surface) return "unsupported";
  const { TuiAltScreen, TuiMainScreen } = surface.classes;
  if (typeof TuiAltScreen === "function" && tui instanceof TuiAltScreen) return "fullscreen";
  if (typeof TuiMainScreen === "function" && tui instanceof TuiMainScreen) return "regular";
  // An instance of another pi-tui copy (or not a TUI at all): the classes we
  // patch are not the ones pi runs.
  return "unsupported";
}

/** Classify the live TUI, loading pi-tui first. */
export async function classifyTui(tui: unknown): Promise<CopyMode | "unsupported"> {
  await loadHost();
  return tuiModeOf(tui);
}

/**
 * True when `tui` is an instance of the TuiAltScreen class this process
 * patched, i.e. when the code pi runs is the code we hook. False means the
 * patches sit on a class pi never instantiates (another copy of pi-tui, or a
 * non-fullscreen TUI): copy would stay unchanged, silently.
 */
export async function isPatchedTui(tui: unknown): Promise<boolean> {
  await loadHost();
  return tuiModeOf(tui) === "fullscreen";
}

export const WARNING_PREFIX = "pi-true";

export function warningMessage(result: InstallResult): string {
  return `${WARNING_PREFIX}: pi ${result.version} not supported, copy unchanged`;
}

interface Installed {
  record: ProvenanceRecord;
  /** Markdown/Text/Editor hooks: installed in both modes. */
  renderPatches: Array<[Target, string]>;
  /** TuiAltScreen selection layer: fullscreen only. */
  selectionPatches: Array<[Target, string]>;
}

let installed: Installed | undefined;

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

function renderSpecsOf(surface: PiSurface): TargetSpec[] {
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
        ["getVisualLayout", 1],
      ],
    },
  ];
}

function selectionSpecsOf(surface: PiSurface): TargetSpec[] {
  return [
    {
      className: "TuiAltScreen",
      proto: surface.classes.TuiAltScreen.prototype,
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

function problemsOf(surface: PiSurface, specs: TargetSpec[], classNames: string[]): TargetProblem[] {
  const problems: TargetProblem[] = [];
  for (const name of classNames) {
    if (typeof (surface.classes as unknown as Record<string, unknown>)[name] !== "function") {
      problems.push({ member: name, detail: `@earendil-works/pi-tui ${name} missing` });
    }
  }
  for (const spec of specs) {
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

/** Every render-hook target this pi does not have with the expected shape. */
function renderProblems(surface: PiSurface): TargetProblem[] {
  return problemsOf(surface, renderSpecsOf(surface), ["Markdown", "Text", "Editor"]);
}

/** Every selection-layer target this pi does not have with the expected shape. */
function selectionProblems(surface: PiSurface): TargetProblem[] {
  return problemsOf(surface, selectionSpecsOf(surface), ["TuiAltScreen"]);
}

/** Every target (render hooks and selection layer) this pi does not have. */
function targetProblems(surface: PiSurface): TargetProblem[] {
  return [...renderProblems(surface), ...selectionProblems(surface)];
}

/**
 * The copy feature's probe: members of this pi the render hooks need and do
 * not find. The selection layer is verified in start(), where the TUI mode is
 * known: regular mode does not need it. Synchronous by contract; the entry
 * point awaits loadHost() before probing, so a failed import is reported here
 * instead of throwing.
 */
export function probeCopy(): string[] {
  const surface = loadedSurface();
  if (!surface) return [surfaceFailure() ?? "@earendil-works/pi-tui"];
  return renderProblems(surface).map((problem) => problem.member);
}

/** The full failure sentence for the first broken render target, or null. */
export function verifyRenderTargets(surface: PiSurface): string | null {
  return renderProblems(surface)[0]?.detail ?? null;
}

/**
 * The full failure sentence for the first broken target of either layer, or
 * null when all match. Used in fullscreen mode, where both are required.
 */
export function verifyTargets(surface: PiSurface): string | null {
  return targetProblems(surface)[0]?.detail ?? null;
}

/**
 * Add the fullscreen selection layer to an install that is already running.
 * Idempotent; all-or-nothing. Returns the failure sentence when this pi's
 * TuiAltScreen does not match.
 */
export function installCopySelectionLayer(): { ok: boolean; reason?: string } {
  if (!installed) return { ok: false, reason: "copy is not installed" };
  if (installed.selectionPatches.length > 0) return { ok: true };
  const surface = loadedSurface();
  if (!surface) return { ok: false, reason: surfaceFailure() ?? "@earendil-works/pi-tui" };
  const failure = selectionProblems(surface)[0];
  if (failure) return { ok: false, reason: failure.detail };
  const added: Array<[Target, string]> = [];
  try {
    installAltScreenHooks(surface.classes, installed.record, surface.utils);
    for (const [name] of selectionSpecsOf(surface)[0].methods) {
      const proto = surface.classes.TuiAltScreen.prototype;
      if (isPatched(proto, name)) added.push([proto, name]);
    }
  } catch (error) {
    for (const [target, name] of added.reverse()) unpatch(target, name);
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  installed.selectionPatches = added;
  return { ok: true };
}

/** Remove the selection layer, keeping the render hooks. Idempotent. */
export function removeCopySelectionLayer(): void {
  if (!installed) return;
  for (const [target, name] of installed.selectionPatches) unpatch(target, name);
  installed.selectionPatches = [];
}

/** True while the fullscreen selection layer is installed. */
export function isSelectionLayerInstalled(): boolean {
  return (installed?.selectionPatches.length ?? 0) > 0;
}

/** pi version of the running install, for the idempotent second call. */
let cachedVersion = UNKNOWN_VERSION;

/**
 * Verify every target and install all hooks, or nothing. Safe to call again
 * while installed (no-op). Idempotent on prototype level too: already patched
 * members are left alone.
 */
export async function installPiTrueCopy(options: InstallOptions = {}): Promise<InstallResult> {
  if (installed) return { ok: true, version: cachedVersion };
  const mode: CopyMode = options.mode ?? "fullscreen";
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
  const failure = mode === "regular" ? verifyRenderTargets(surface) : verifyTargets(surface);
  if (failure) {
    return { ok: false, reason: failure, version };
  }

  const capacity = options.capacity ?? (mode === "regular" ? REGULAR_CAPACITY : DEFAULT_CAPACITY);
  const record = new ProvenanceRecord(capacity);
  const renderPatches: Array<[Target, string]> = [];
  const track = (proto: Target, name: string) => {
    if (isPatched(proto, name)) renderPatches.push([proto, name]);
  };
  try {
    installMarkdownHooks(surface.classes, record, surface.utils);
    track(surface.classes.Markdown.prototype, "wrapCellText");
    track(surface.classes.Markdown.prototype, "renderBlock");
    installTextHooks(surface.classes, record, surface.utils);
    track(surface.classes.Text.prototype, "render");
    installEditorHooks(surface.classes, record, surface.utils, options.onEditorTui);
    track(surface.classes.Editor.prototype, "render");
    track(surface.classes.Editor.prototype, "getVisualLayout");
  } catch (error) {
    // All-or-nothing: remove anything that got applied.
    for (const [target, name] of renderPatches.reverse()) unpatch(target, name);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      version,
    };
  }
  cachedVersion = version;
  installed = { record, renderPatches, selectionPatches: [] };
  if (mode === "regular") return { ok: true, version };
  const layer = installCopySelectionLayer();
  if (!layer.ok) {
    uninstallPiTrueCopy();
    return { ok: false, reason: layer.reason ?? "selection layer failed", version };
  }
  return { ok: true, version };
}

export function uninstallPiTrueCopy(): void {
  if (!installed) return;
  for (const [target, name] of installed.renderPatches) unpatch(target, name);
  for (const [target, name] of installed.selectionPatches) unpatch(target, name);
  installed.record.clear();
  installed = undefined;
}

/** The live record (for tests and diagnostics); undefined when not installed. */
export function getRecord(): ProvenanceRecord | undefined {
  return installed?.record;
}
