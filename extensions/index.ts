/**
 * pi-true — one pi package, two features.
 *
 * - copy: in fullscreen mode a mouse selection copies text, not screen rows.
 * - edit: pi's input box with a real selection (shift+arrows or a drag, cut,
 *   copy, undo, redo).
 *
 * This is the only `export default` of the package (package.json `pi.extensions`).
 * It builds the host, loads the preferences, starts every enabled feature and
 * registers the `/true` menu. A feature this pi cannot support stays off with
 * one warning; the others keep running.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { copyFeature } from "../src/features/copy/index.ts";
import { loadHost } from "../src/features/copy/surface.ts";
import { editFeature } from "../src/features/edit/index.ts";
import { FeatureRunner } from "../src/features/runner.ts";
import type { Feature } from "../src/features/types.ts";
import { createHost, type Host } from "../src/host.ts";
import { openMenu } from "../src/menu.ts";
import { loadSettings, settingsFile } from "../src/settings.ts";

const FEATURES: Feature[] = [copyFeature, editFeature];

/**
 * Shortcut for the settings panel: option+, as cmd+, opens the settings of a Mac app. On macOS
 * option+, types a symbol unless the terminal sends alt (README: Ghostty keybinds).
 */
export const MENU_SHORTCUT = "alt+,";

// Restoring the terminal cursor on process exit: one `exit` listener, however
// many times the factory runs (tests load it repeatedly in one process).
const exits = new Set<() => void>();
let exitHooked = false;

function onExit(stop: () => void): void {
  exits.add(stop);
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", () => {
    for (const stopSession of exits) stopSession();
  });
}

export default async function (pi: ExtensionAPI): Promise<void> {
  // pi awaits a factory that returns a promise before startup continues
  // (docs/extensions.md), so the pi-tui import cannot race session_start and
  // the copy probe has its surface ready.
  await loadHost().catch(() => undefined);

  let session: { host: Host; runner: FeatureRunner } | undefined;

  const stopSession = (): void => {
    if (!session) return;
    const current = session;
    session = undefined;
    current.runner.stopAll();
    current.host.cursor.release();
  };

  const showMenu = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.mode !== "tui") {
      ctx.ui.notify("pi-true: /true needs TUI mode", "error");
      return;
    }
    if (!session) {
      ctx.ui.notify("pi-true: no active session", "error");
      return;
    }
    await openMenu(ctx, session.runner);
  };

  pi.registerCommand("true", {
    description: "pi-true settings: turn features on or off (option+,)",
    handler: async (_args, ctx) => showMenu(ctx),
  });
  pi.registerShortcut(MENU_SHORTCUT, {
    description: "pi-true settings",
    handler: async (ctx) => showMenu(ctx),
  });

  pi.on("session_shutdown", () => stopSession());
  onExit(stopSession);

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    stopSession();
    const file = settingsFile();
    const settings = loadSettings(file);
    const host = createHost(pi, ctx, { settings, settingsFile: file });
    const runner = new FeatureRunner(FEATURES, host);
    session = { host, runner };
    await runner.startAll(settings.features, ctx);
  });
}
