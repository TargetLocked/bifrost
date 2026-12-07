// Fork-only: the OSS build hides features it cannot run instead of showing an
// enterprise upsell. Always on in OSS builds; enterprise builds are untouched.
import type { NavItem } from "@/components/navigation/navItem";

/**
 * Routes whose OSS page is only an upsell but which the navigation does not
 * mark enterpriseOnly (it never links them in OSS).
 */
export const EXTRA_HIDDEN_ROUTES = ["/workspace/home", "/workspace/mcp-auth-config"];

/** Where a visit to a hidden route lands. */
export const HIDDEN_ROUTE_REDIRECT = "/workspace/logs";

/** Drops enterpriseOnly items, and any parent left with no sub-items because of it. */
export function pruneEnterpriseOnly(items: NavItem[]): NavItem[] {
	const out: NavItem[] = [];
	for (const item of items) {
		if (item.enterpriseOnly) continue;
		if (item.subItems?.length) {
			const subItems = pruneEnterpriseOnly(item.subItems);
			if (subItems.length === 0) continue;
			out.push({ ...item, subItems });
		} else {
			out.push(item);
		}
	}
	return out;
}

/** Every route an enterpriseOnly item or its sub-items link to, plus EXTRA_HIDDEN_ROUTES. */
export function hiddenRoutes(items: NavItem[]): string[] {
	const routes = new Set<string>(EXTRA_HIDDEN_ROUTES);
	const collect = (list: NavItem[], hidden: boolean) => {
		for (const item of list) {
			const h = hidden || !!item.enterpriseOnly;
			if (h && !item.isExternal) routes.add(item.url);
			if (item.subItems) collect(item.subItems, h);
		}
	};
	collect(items, false);
	return [...routes];
}

export function isHiddenPath(pathname: string, routes: string[]): boolean {
	const path = pathname.replace(/\/+$/, "") || "/";
	return routes.some((r) => path === r || path.startsWith(r + "/"));
}

/** Observability connectors whose OSS panel is only an upsell. */
export const ENTERPRISE_CONNECTORS = ["datadog", "bigquery", "kafka", "pubsub", "splunk"];

/** Whether the OSS build lists a connector: not enterprise-only and not marked coming soon. */
export function isOSSConnector(connector: { id: string; disabled?: boolean }): boolean {
	return !connector.disabled && !ENTERPRISE_CONNECTORS.includes(connector.id);
}
/**
 * Inserts entry right after the item with id afterId, wherever it sits in the tree.
 * When afterId is gone (upstream renamed it), the entry goes at the end of the parent
 * named by fallbackParentId, or at the top level, so it never silently disappears.
 */
export function insertNavItem(items: NavItem[], afterId: string, entry: NavItem, fallbackParentId?: string): NavItem[] {
	const insert = (list: NavItem[]): [NavItem[], boolean] => {
		const i = list.findIndex((item) => item.id === afterId);
		if (i !== -1) return [[...list.slice(0, i + 1), entry, ...list.slice(i + 1)], true];
		for (let j = 0; j < list.length; j++) {
			const subItems = list[j].subItems;
			if (!subItems) continue;
			const [next, done] = insert(subItems);
			if (done) return [list.map((item, k) => (k === j ? { ...item, subItems: next } : item)), true];
		}
		return [list, false];
	};
	const [out, done] = insert(items);
	if (done) return out;
	const parent = fallbackParentId ? items.findIndex((item) => item.id === fallbackParentId) : -1;
	if (parent === -1) return [...items, entry];
	return items.map((item, k) => (k === parent ? { ...item, subItems: [...(item.subItems ?? []), entry] } : item));
}