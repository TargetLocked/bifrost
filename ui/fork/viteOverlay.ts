// Fork-only build hook, so the fork changes upstream behaviour without editing upstream files.
//
// 1. Module overrides (every build): an import of an upstream module listed in
//    MODULE_OVERRIDES resolves to its fork wrapper instead, except the wrapper's own import
//    of it. The wrapper re-exports the module and replaces what it needs to.
// 2. Enterprise overlay (OSS builds): a module under app/_fallbacks/enterprise is replaced
//    by the file at the same relative path under fork/enterprise when one exists.
//
// Both act on resolved file paths, so they also catch relative imports, which an alias would
// miss. A replacement must export what the file it replaces exports; fork/overlay.test.ts
// checks that every target still exists upstream.
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/** Upstream module (relative to ui/) -> fork wrapper (relative to ui/). */
export const MODULE_OVERRIDES: Record<string, string> = {
	"components/navigation/navItems.tsx": "fork/navItems.tsx",
};

export const FALLBACK_DIR = path.join("app", "_fallbacks", "enterprise");
export const OVERLAY_DIR = path.join("fork", "enterprise");

export function enterpriseOverlay(uiRoot: string, ossBuild: boolean): Plugin {
	const fallbackDir = path.join(uiRoot, FALLBACK_DIR) + path.sep;
	const overlayDir = path.join(uiRoot, OVERLAY_DIR);
	const overrides = new Map(Object.entries(MODULE_OVERRIDES).map(([from, to]) => [path.join(uiRoot, from), path.join(uiRoot, to)]));
	return {
		name: "fork-overlay",
		enforce: "pre",
		async resolveId(source, importer, options) {
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
			if (!resolved || resolved.external) return null;
			const file = resolved.id.split("?")[0];
			const override = overrides.get(file);
			if (override) {
				return importer?.split("?")[0] === override ? null : override;
			}
			if (!ossBuild || !file.startsWith(fallbackDir)) return null;
			const candidate = path.join(overlayDir, file.slice(fallbackDir.length));
			return fs.existsSync(candidate) ? candidate : null;
		},
	};
}