import { createFileRoute, Outlet, useChildMatches } from "@tanstack/react-router";
import { NoPermissionView } from "@/components/noPermissionView";
import { RbacOperation, RbacResource, useRbac } from "@enterprise/lib";
import AliasesPage from "./page";

// Fork-only page: aliases are stored as routing rules, so routing-rule permissions apply.
function RouteComponent() {
	const hasRoutingRulesAccess = useRbac(RbacResource.RoutingRules, RbacOperation.View);
	const childMatches = useChildMatches();
	if (!hasRoutingRulesAccess) {
		return <NoPermissionView entity="aliases" />;
	}
	return childMatches.length === 0 ? <AliasesPage /> : <Outlet />;
}

export const Route = createFileRoute("/workspace/aliases")({
	component: RouteComponent,
});