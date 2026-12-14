/**
 * Copy feature: a selection copies the text the user sees, not screen rows.
 *
 * Two modes, decided from the live TUI pi hands the widget factory:
 *
 * - fullscreen (`TuiAltScreen`): pi-true owns the selection. Mouse gestures
 *   copy logical text (soft wraps joined, table cells as TSV); the hooks in
 *   hooks/ do the recording and the selection layer.
 * - regular (`TuiMainScreen`): the terminal owns selection and copy. pi-true
 *   only records what it renders, and a clipboard watcher rewrites a copy that
 *   it fully recognises (clipboard-watch.ts + text-resolve.ts).
 *
 * A `/settings` switch recreates the TUI without a new `session_start`; the
 * editor render hook reports the live TUI on every frame, so the mode is
 * followed at runtime too. Before that, a new session always picks the right
 * mode at `session_start`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Host } from "../../host.ts";
import type { Feature } from "../types.ts";
import {
  classifyTui,
  getRecord,
  installCopySelectionLayer,
  installPiTrueCopy,
  isSelectionLayerInstalled,
  probeCopy,
  removeCopySelectionLayer,
  tuiModeOf,
  uninstallPiTrueCopy,
  type CopyMode,
} from "./install.ts";
import { loadedSurface, piVersion } from "./surface.ts";
import { startClipboardWatch, type ClipboardWatch } from "./clipboard-watch.ts";

/**
 * The live TUI instance pi is running, or undefined when it cannot be reached.
 *
 * The extension context exposes no `tui` field (checked against pi 1.9.1's
 * ExtensionContext): the only documented handle on the live instance is the
 * factory argument of the UI methods. `setWidget` calls its factory with the
 * TUI that renders the widget and returns nothing to wait for, so we set a
 * widget that renders no rows, read the instance, and remove the widget in the
 * same tick. `custom()` would work too but takes keyboard focus, so it does not.
 *
 * When there is no TUI to inspect (pi runs without a UI, or the setWidget probe
 * failed) the probe returns undefined: nothing to check, the install stands
 * without a watcher.
 */
function probeLiveTui(ctx: ExtensionContext): unknown {
  if (ctx.mode !== "tui") return undefined;
  const key = "pi-true:probe";
  let live: unknown;
  try {
    ctx.ui.setWidget(key, (tui) => {
      live = tui;
      return { render: () => [], invalidate: () => {} };
    });
  } catch {
    return undefined;
  } finally {
    try {
      ctx.ui.setWidget(key, undefined);
    } catch {
      // Nothing to clean up if the set failed in the first place.
    }
  }
  return live;
}

/** What `/true` shows next to `active` in regular mode. */
let note: string | undefined;
/** Mode of the running session, and what the watcher/layer currently match. */
let mode: CopyMode | "unsupported" = "unknown";
let watcher: ClipboardWatch | undefined;
let session: { host: Host; ctx: ExtensionContext } | undefined;
let warnedLayer = false;

/**
 * Terminal focus in regular mode (focus reporting, CSI ? 1004 h). `undefined`
 * until the terminal reports once: a terminal without focus events never
 * blocks the watcher.
 */
let focused: boolean | undefined;
let stopFocus: (() => void) | undefined;

const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

function startFocusTracking(ctx: ExtensionContext): void {
  stopFocusTracking();
  focused = undefined;
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = ctx.ui.onTerminalInput((data: string) => {
      const lastIn = data.lastIndexOf(FOCUS_IN);
      const lastOut = data.lastIndexOf(FOCUS_OUT);
      if (lastIn < 0 && lastOut < 0) return undefined;
      focused = lastIn > lastOut;
      return data === FOCUS_IN || data === FOCUS_OUT ? { consume: true } : undefined;
    });
    process.stdout.write("\x1b[?1004h");
  } catch {
    // no focus events: the watcher stays always active
  }
  stopFocus = () => {
    try {
      unsubscribe?.();
      process.stdout.write("\x1b[?1004l");
    } catch {
      // shutting down
    }
  };
}

function stopFocusTracking(): void {
  stopFocus?.();
  stopFocus = undefined;
  focused = undefined;
}

function stopWatcher(): void {
  stopFocusTracking();
  if (!watcher) return;
  const current = watcher;
  watcher = undefined;
  try {
    current.stop();
  } catch {
    // stopping is best effort
  }
}

function startWatcher(host: Host): void {
  stopWatcher();
  const record = getRecord();
  const surface = loadedSurface();
  if (!record || !surface) {
    note = "regular mode: no clipboard watcher (pi-true is not installed)";
    return;
  }
  const outcome = startClipboardWatch({
    record,
    utils: surface.utils,
    write: (text) => host.copy(text),
    isActive: () => focused !== false,
    warn: (message) => {
      note = `regular mode: no clipboard watcher (${message})`;
      host.warn(message);
    },
  });
  if (!outcome.ok) {
    note = `regular mode: no clipboard watcher (${outcome.reason})`;
    return;
  }
  watcher = outcome.watch;
  if (session) startFocusTracking(session.ctx);
  note = `regular mode: clipboard watcher, ${outcome.watch.backend}`;
}

/** The selection layer follows the mode: fullscreen owns the selection again. */
function enableSelectionLayer(): void {
  const layer = installCopySelectionLayer();
  if (layer.ok) {
    warnedLayer = false;
    return;
  }
  if (!warnedLayer) {
    warnedLayer = true;
    session?.host.warn(`copy: fullscreen selection unavailable (${layer.reason ?? "unsupported"})`);
  }
}

function applyMode(next: CopyMode | "unsupported"): void {
  if (next === "unsupported") return;
  mode = next;
  if (next === "regular") {
    removeCopySelectionLayer();
    if (session) startWatcher(session.host);
    return;
  }
  stopWatcher();
  note = undefined;
  if (next === "fullscreen") enableSelectionLayer();
}

/** The live TUI of every editor render; noisy, so it only acts on a change. */
function onEditorTui(tui: unknown): void {
  const next = tuiModeOf(tui);
  if (next === "unsupported" || next === mode) return;
  applyMode(next);
}

export const copyFeature: Feature = {
  name: "copy",
  title: "Copy",
  description:
    "A selection copies text, not screen rows: soft wraps joined, table cells as TSV (fullscreen) or via the clipboard in regular mode",
  level: 4,
  probe: probeCopy,
  note: () => note,
  async start(host: Host, ctx: ExtensionContext) {
    const live = probeLiveTui(ctx);
    const liveMode = live === undefined ? "unknown" : await classifyTui(live);
    if (liveMode === "unsupported") {
      // The class we would patch is not the class pi runs: another copy of
      // pi-tui, or a TUI this extension does not know.
      throw new Error(
        `pi ${await piVersion()} not supported: the live TUI is not the class this extension patched`,
      );
    }
    mode = liveMode;
    session = { host, ctx };
    warnedLayer = false;
    const result = await installPiTrueCopy({
      mode: liveMode === "regular" ? "regular" : "fullscreen",
      onEditorTui,
    });
    if (!result.ok) {
      session = undefined;
      mode = "unknown";
      throw new Error(`pi ${await piVersion()} not supported: ${result.reason ?? "install failed"}`);
    }
    note = undefined;
    // The fullscreen install already carries the selection layer; regular mode
    // starts the clipboard watcher instead.
    if (liveMode === "regular") startWatcher(host);
  },
  stop() {
    stopWatcher();
    session = undefined;
    note = undefined;
    mode = "unknown";
    uninstallPiTrueCopy();
  },
};

/** Test-only: what the running session has installed, without a TUI. */
export function copySessionState(): { mode: CopyMode | "unsupported"; note?: string; backend?: string } {
  return { mode, note, backend: watcher?.backend };
}

/** Test-only: the current watcher, if any. */
export function currentWatcher(): ClipboardWatch | undefined {
  return watcher;
}

/** Test-only: force the mode reconciliation the editor hook performs. */
export function applyTuiModeForTest(next: CopyMode): void {
  applyMode(next);
}

/** Test-only: whether the fullscreen layer is installed right now. */
export function selectionLayerForTest(): boolean {
  return isSelectionLayerInstalled();
}
