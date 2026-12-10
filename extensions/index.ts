/**
 * pi-true-copy — pi extension entry point.
 *
 * Mouse selection in pi's fullscreen mode copies text, not screen rows.
 * No UI: select, and the clipboard is right (see DESIGN.md).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  installPiTrueCopy,
  isPatchedTui,
  uninstallPiTrueCopy,
  warningMessage,
  type InstallResult,
} from "../src/install.ts";

/**
 * The live TUI instance pi is running, or undefined when it cannot be reached.
 *
 * The extension context exposes no `tui` field (checked against pi 1.9.0's
 * ExtensionContext): the only documented handle on the live instance is the
 * factory argument of the UI methods. `setWidget` calls its factory with the
 * TUI that renders the widget and returns nothing to wait for, so we set a
 * widget that renders no rows, read the instance, and remove the widget in the
 * same tick. `custom()` would work too but takes keyboard focus, so it does not.
 *
 * In print/json/rpc modes there is no TUI to inspect and the probe returns
 * undefined: nothing to check, the install stands.
 */
function probeLiveTui(ctx: ExtensionContext): unknown {
  if (ctx.mode !== "tui") return undefined;
  const key = "pi-true-copy:probe";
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

export default async function (pi: ExtensionAPI): Promise<void> {
  // pi awaits an extension factory that returns a promise before startup
  // continues (docs/extensions.md), so session_start cannot race the install.
  const result: InstallResult = await installPiTrueCopy();
  let warned = false;
  const warnOnce = (version: string, ctx: ExtensionContext): void => {
    if (warned) return;
    warned = true;
    ctx.ui.notify(warningMessage({ ok: false, version }), "warning");
  };

  pi.on("session_start", async (_event, ctx) => {
    if (!result.ok) {
      warnOnce(result.version, ctx);
      return;
    }
    // Runtime self-check: the class we patched must be the class pi runs. The
    // bare specifier makes this hold by construction; the check catches a
    // pi-tui loaded from a second copy (or a non-fullscreen TUI) instead of
    // silently doing nothing.
    const live = probeLiveTui(ctx);
    if (live === undefined) return;
    if (await isPatchedTui(live)) return;
    uninstallPiTrueCopy();
    warnOnce(result.version, ctx);
  });

  pi.on("session_shutdown", async () => {
    uninstallPiTrueCopy();
  });
}
