import { describe, expect, it } from "vitest";
import type { NavItem } from "@/components/navigation/navItem";
import { hiddenRoutes, insertNavItem, isHiddenPath, isOSSConnector, pruneEnterpriseOnly } from "./hiddenFeatures";

const Icon = () => null;
const item = (id: string, url: string, extra: Partial<NavItem> = {}): NavItem => ({
	id,
	title: id,
	url,
	icon: Icon,
	hasAccess: true,
	...extra,
});

const tree: NavItem[] = [
	item("logs", "/workspace/logs"),
	item("cluster", "/workspace/cluster", {
		enterpriseOnly: true,
		subItems: [item("cluster.nodes", "/workspace/cluster/overview"), item("cluster.settings", "/workspace/cluster/settings")],
	}),
	item("governance", "/workspace/governance", {
		subItems: [item("vk", "/workspace/governance/virtual-keys"), item("users", "/workspace/governance/users", { enterpriseOnly: true })],
	}),
	item("edge", "/workspace/edge", { subItems: [item("edge.devices", "/workspace/edge/devices", { enterpriseOnly: true })] }),
];

describe("pruneEnterpriseOnly", () => {
	it("drops enterprise items and parents left empty", () => {
		const pruned = pruneEnterpriseOnly(tree);
		expect(pruned.map((i) => i.id)).toEqual(["logs", "governance"]);
		expect(pruned[1].subItems?.map((i) => i.id)).toEqual(["vk"]);
	});
});

describe("hiddenRoutes", () => {
	const routes = hiddenRoutes(tree);
	it("collects enterprise items with their sub-items and the extras", () => {
		expect(routes).toEqual(
			expect.arrayContaining([
				"/workspace/cluster",
				"/workspace/cluster/overview",
				"/workspace/cluster/settings",
				"/workspace/governance/users",
				"/workspace/edge/devices",
				"/workspace/home",
			]),
		);
		expect(routes).not.toContain("/workspace/governance");
		expect(routes).not.toContain("/workspace/logs");
	});
	it("matches a route and its children only", () => {
		expect(isHiddenPath("/workspace/cluster/storage/", routes)).toBe(true);
		expect(isHiddenPath("/workspace/governance/users", routes)).toBe(true);
		expect(isHiddenPath("/workspace/governance/virtual-keys", routes)).toBe(false);
		expect(isHiddenPath("/workspace/clusters", routes)).toBe(false);
	});
});

describe("isOSSConnector", () => {
	it("drops enterprise and coming-soon connectors", () => {
		expect(isOSSConnector({ id: "otel" })).toBe(true);
		expect(isOSSConnector({ id: "datadog" })).toBe(false);
		expect(isOSSConnector({ id: "newrelic", disabled: true })).toBe(false);
	});
});
describe("insertNavItem", () => {
	const icon = (() => null) as never;
	const item = (id: string, subItems?: NavItem[]): NavItem => ({ id, title: id, url: "/" + id, icon, hasAccess: true, subItems });
	const tree = [item("a"), item("models", [item("models.routing-rules"), item("models.complexity-router")])];
	const ids = (items: NavItem[]): unknown => items.map((i) => (i.subItems ? [i.id, ids(i.subItems)] : i.id));

	it("places the entry after its anchor, at any depth", () => {
		expect(ids(insertNavItem(tree, "models.routing-rules", item("models.aliases")))).toEqual([
			"a",
			["models", ["models.routing-rules", "models.aliases", "models.complexity-router"]],
		]);
	});
	it("falls back to the end of the parent, then the top level, when the anchor is gone", () => {
		expect(ids(insertNavItem(tree, "gone", item("x"), "models"))).toEqual([
			"a",
			["models", ["models.routing-rules", "models.complexity-router", "x"]],
		]);
		expect(ids(insertNavItem(tree, "gone", item("x"), "also-gone"))).toEqual([
			"a",
			["models", ["models.routing-rules", "models.complexity-router"]],
			"x",
		]);
	});
	it("does not change the input", () => {
		insertNavItem(tree, "models.routing-rules", item("y"));
		expect(tree[1].subItems).toHaveLength(2);
	});
});