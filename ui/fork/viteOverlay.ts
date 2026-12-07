// Fork-only build hook. In OSS builds, a module under app/_fallbacks/enterprise
// is replaced by the file at the same relative path under fork/enterprise when
// one exists. It acts on resolved file paths, so it also catches the relative
// imports the fallbacks use among themselves, which an alias would miss.
// Overlay files must export what the file they replace exports.
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export function enterpriseOverlay(uiRoot: string, enabled: boolean): Plugin {
	const fallbackDir = path.join(uiRoot, "app", "_fallbacks", "enterprise") + path.sep;
	const overlayDir = path.join(uiRoot, "fork", "enterprise");
	return {
		name: "fork-enterprise-overlay",
		enforce: "pre",
		async resolveId(source, importer, options) {
			if (!enabled) return null;
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
			if (!resolved || resolved.external) return null;
			const file = resolved.id.split("?")[0];
			if (!file.startsWith(fallbackDir)) return null;
			const candidate = path.join(overlayDir, file.slice(fallbackDir.length));
			return fs.existsSync(candidate) ? candidate : null;
		},
	};
}