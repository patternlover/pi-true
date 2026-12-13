/**
 * Copy feature: in fullscreen mode a mouse selection copies the text the user
 * sees, not the screen rows. The implementation (hooks, record, resolver) lives
 * next to this file; this module is the feature contract around it: probe the
 * targets, install all-or-nothing on start, uninstall on stop.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Host } from "../../host.ts";
import type { Feature } from "../types.ts";
import { installPiTrueCopy, isPatchedTui, probeCopy, uninstallPiTrueCopy } from "./install.ts";
import { piVersion } from "./surface.ts";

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
 * In print/json/rpc modes there is no TUI to inspect and the probe returns
 * undefined: nothing to check, the install stands.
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

export const copyFeature: Feature = {
  name: "copy",
  title: "Copy",
  description: "A mouse selection copies text, not screen rows: soft wraps joined, table cells as TSV",
  level: 4,
  probe: probeCopy,
  async start(_host: Host, ctx: ExtensionContext) {
    const result = await installPiTrueCopy();
    if (!result.ok) throw new Error(result.reason ?? "install failed");
    // Runtime self-check: the class we patched must be the class pi runs. The
    // bare specifier makes this hold by construction; the check catches a
    // pi-tui loaded from a second copy (or a non-fullscreen TUI) instead of
    // silently doing nothing.
    const live = probeLiveTui(ctx);
    if (live === undefined) return;
    if (await isPatchedTui(live)) return;
    uninstallPiTrueCopy();
    throw new Error(`pi ${await piVersion()} not supported: the live TUI is not the class this extension patched`);
  },
  stop() {
    uninstallPiTrueCopy();
  },
};
