// Fork overlay for app/_fallbacks/enterprise/components/views/contactUsView.tsx.
// Every OSS enterprise upsell renders through that view. Here it renders nothing,
// and when it is the whole page of a hidden route it sends the visitor away.
import { useNavItemsUnpruned } from "@/components/navigation/navItems";
import { Navigate, useLocation } from "@tanstack/react-router";
import { useMemo } from "react";
import { HIDDEN_ROUTE_REDIRECT, hiddenRoutes, isHiddenPath } from "../../../hiddenFeatures";

interface Props {
	className?: string;
	icon: React.ReactNode;
	title: string;
	description?: string;
	readmeLink: string;
	align?: "middle" | "top";
	testIdPrefix?: string;
}

export default function ContactUsView(_props: Props) {
	const items = useNavItemsUnpruned();
	const { pathname } = useLocation();
	const routes = useMemo(() => hiddenRoutes(items), [items]);
	if (isHiddenPath(pathname, routes)) {
		return <Navigate to={HIDDEN_ROUTE_REDIRECT} replace />;
	}
	return null;
}