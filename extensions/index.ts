/**
 * pi-true-copy — pi extension entry point.
 *
 * Mouse selection in pi's fullscreen mode copies text, not screen rows.
 * No UI: select, and the clipboard is right (see DESIGN.md).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installPiTrueCopy, uninstallPiTrueCopy, warningMessage, type InstallResult } from "../src/install.ts";

export default async function (pi: ExtensionAPI): Promise<void> {
  // pi awaits an extension factory that returns a promise before startup
  // continues (docs/extensions.md), so session_start cannot race the install.
  const result: InstallResult = await installPiTrueCopy();
  let warned = false;

  pi.on("session_start", async (_event, ctx) => {
    if (!result.ok && !warned) {
      warned = true;
      ctx.ui.notify(warningMessage(result), "warning");
    }
  });

  pi.on("session_shutdown", async () => {
    uninstallPiTrueCopy();
  });
}
