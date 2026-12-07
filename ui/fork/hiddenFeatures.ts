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