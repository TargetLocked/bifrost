// Guards the fork's build-time replacements (fork/viteOverlay.ts) against upstream moving or
// renaming what they replace. A replacement whose target is gone is skipped by the build
// without any error, so these checks are what turns that into a failing rebase.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FALLBACK_DIR, MODULE_OVERRIDES, OVERLAY_DIR } from "./viteOverlay";

const uiRoot = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(uiRoot, rel), "utf8");

/** Names a module exports: default, declarations, and export lists. */
function exportedNames(source: string): Set<string> {
	const names = new Set<string>();
	if (/^export default\b/m.test(source)) names.add("default");
	for (const m of source.matchAll(
		/^export (?:declare )?(?:async )?(?:function\*?|const|let|var|class|interface|type|enum) ([A-Za-z0-9_$]+)/gm,
	)) {
		names.add(m[1]);
	}
	for (const m of source.matchAll(/^export (?:type )?\{([^}]*)\}(?! from)/gm)) {
		for (const part of m[1].split(",")) {
			const name = part
				.trim()
				.split(/\s+as\s+/)
				.pop()
				?.replace(/^type\s+/, "");
			if (name) names.add(name);
		}
	}
	return names;
}

function filesUnder(rel: string): string[] {
	const dir = path.join(uiRoot, rel);
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
}

describe("enterprise overlay", () => {
	const overlays = filesUnder(OVERLAY_DIR);

	it("has files to check", () => {
		expect(overlays.length).toBeGreaterThan(0);
	});

	it.each(overlays)("%s replaces an upstream fallback that still exists", (rel) => {
		expect(fs.existsSync(path.join(uiRoot, FALLBACK_DIR, rel)), `${FALLBACK_DIR}/${rel} is gone upstream`).toBe(true);
	});

	it.each(overlays)("%s exports everything the fallback exports", (rel) => {
		const upstream = exportedNames(read(path.join(FALLBACK_DIR, rel)));
		const overlay = exportedNames(read(path.join(OVERLAY_DIR, rel)));
		expect([...upstream].filter((n) => !overlay.has(n))).toEqual([]);
	});
});

describe("module overrides", () => {
	it.each(Object.entries(MODULE_OVERRIDES))("%s still exists and %s re-exports it", (from, to) => {
		expect(fs.existsSync(path.join(uiRoot, from)), `${from} is gone upstream`).toBe(true);
		const wrapper = read(to);
		const spec = "@/" + from.replace(/\.tsx?$/, "");
		expect(wrapper).toContain(`export * from "${spec}"`);
	});

	it("the nav wrapper replaces a hook upstream still exports", () => {
		expect(exportedNames(read("components/navigation/navItems.tsx")).has("useNavItems")).toBe(true);
	});

	it("the nav ids the Aliases entry is placed by still exist", () => {
		const source = read("components/navigation/navItems.tsx");
		expect(source).toContain('id: "models.routing-rules"');
		expect(source).toContain('id: "models"');
	});
});

describe("exportedNames", () => {
	it("reads the export forms the overlays use", () => {
		const names = exportedNames(
			'export default function A() {}\nexport function b() {}\nexport const c = 1;\nexport interface D {}\nexport { e, f as g };\nexport { h } from "x";',
		);
		expect([...names].sort()).toEqual(["D", "b", "c", "default", "e", "g"]);
	});
});