/**
 * Fork wrapper of components/navigation/navItems.tsx, which stays exactly as upstream has it.
 *
 * The build (fork/viteOverlay.ts) sends every import of that module here, except this
 * file's own, so the sidebar and the command palette get this useNavItems: upstream's
 * tree without the enterprise-only items in the OSS build.
 */
import * as upstream from "@/components/navigation/navItems";
import type { NavItem } from "@/components/navigation/navItem";
import { IS_ENTERPRISE } from "@/lib/constants/config";
import { useMemo } from "react";
import { pruneEnterpriseOnly } from "./hiddenFeatures";

export * from "@/components/navigation/navItems";

/** The full upstream tree, enterpriseOnly entries included. */
export function useNavItemsUnpruned(): NavItem[] {
	return upstream.useNavItems();
}

export function useNavItems(): NavItem[] {
	const items = upstream.useNavItems();
	return useMemo(() => (IS_ENTERPRISE ? items : pruneEnterpriseOnly(items)), [items]);
}