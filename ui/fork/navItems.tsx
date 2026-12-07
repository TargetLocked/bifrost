/**
 * Fork wrapper of components/navigation/navItems.tsx, which stays exactly as upstream has it.
 *
 * The build (fork/viteOverlay.ts) sends every import of that module here, except this
 * file's own, so the sidebar and the command palette get this useNavItems: upstream's
 * tree plus the Aliases page, without the enterprise-only items in the OSS build.
 */
import * as upstream from "@/components/navigation/navItems";
import type { NavItem } from "@/components/navigation/navItem";
import { IS_ENTERPRISE } from "@/lib/constants/config";
import { RbacOperation, RbacResource, useRbac } from "@enterprise/lib";
import { Tags } from "lucide-react";
import { useMemo } from "react";
import { insertNavItem, pruneEnterpriseOnly } from "./hiddenFeatures";

export * from "@/components/navigation/navItems";

/** The full upstream tree, enterpriseOnly entries included. */
export function useNavItemsUnpruned(): NavItem[] {
	return upstream.useNavItems();
}

export function useNavItems(): NavItem[] {
	const items = upstream.useNavItems();
	const hasRoutingRulesAccess = useRbac(RbacResource.RoutingRules, RbacOperation.View);
	return useMemo(() => {
		const aliases: NavItem = {
			id: "models.aliases",
			title: "Aliases", // i18n-ignore: fork page, English only
			url: "/workspace/aliases",
			icon: Tags,
			hasAccess: hasRoutingRulesAccess,
		};
		const withAliases = insertNavItem(items, "models.routing-rules", aliases, "models");
		return IS_ENTERPRISE ? withAliases : pruneEnterpriseOnly(withAliases);
	}, [items, hasRoutingRulesAccess]);
}