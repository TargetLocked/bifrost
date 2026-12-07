import { describe, expect, it } from "vitest";
import type { NavItem } from "@/components/navigation/navItem";
import { hiddenRoutes, isHiddenPath, isOSSConnector, pruneEnterpriseOnly } from "./hiddenFeatures";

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