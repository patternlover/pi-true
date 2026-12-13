// One extension, several features. Each lives in src/features/<name>/ and is started here,
// in order, with the same host (clipboard, theme, warnings). Adding the copy fix from
// pi-true-copy = one folder plus one line in FEATURES.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { editFeature } from "./features/edit/index.ts";
import { createHost, type Feature, type Host } from "./shared/host.ts";

const FEATURES: Feature[] = [editFeature];

export default function (pi: ExtensionAPI) {
	let host: Host | undefined;
	const stopAll = () => {
		if (!host) return;
		for (const feature of FEATURES) {
			try {
				feature.stop?.(host);
			} catch {
				// shutting down: nothing left to report to
			}
		}
		host.cursor.release();
		host = undefined;
	};
	pi.on("session_shutdown", stopAll);
	process.once("exit", stopAll);

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		stopAll();
		host = createHost(pi, ctx);
		for (const feature of FEATURES) {
			try {
				feature.start(host, ctx);
			} catch (error) {
				host.warn(`${feature.name} failed to start (${(error as Error).message}), left off`);
			}
		}
	});
}
