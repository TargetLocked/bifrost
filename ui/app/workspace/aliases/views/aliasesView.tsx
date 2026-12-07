/**
 * Alias panel (fork-only): model aliases kept as routing rules, and the
 * alias-catalog plugin's settings. UI copy is English-only.
 */

import { LoadErrorView } from "@/components/loadErrorView";
import PageTitle from "@/components/pageTitle";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alertDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getErrorMessage } from "@/lib/store";
import { useGetVirtualKeyQuery } from "@/lib/store/apis/governanceApi";
import { useCreatePluginMutation, useGetPluginsQuery, useUpdatePluginMutation } from "@/lib/store/apis/pluginsApi";
import { useDeleteRoutingRuleMutation, useGetRoutingRulesQuery, useUpdateRoutingRuleMutation } from "@/lib/store/apis/routingRulesApi";
import type { CreatePluginRequest } from "@/lib/types/plugins";
import type { RoutingRule } from "@/lib/types/routingRules";
import { showLoadError } from "@/lib/utils/loadError";
import { RbacOperation, RbacResource, useRbac } from "@enterprise/lib";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Pencil, Plus, Tags, Trash2, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ALIAS_CATALOG_PLUGIN, type Alias, isAliasNamed, primaryTarget, ruleToAlias } from "../lib/alias";
import { AliasSheet } from "./aliasSheet";

const POLLING_INTERVAL = 5000;
const CATALOG_PLACEMENT = "pre_builtin";

function VirtualKeyName({ id }: { id: string }) {
	const { data } = useGetVirtualKeyQuery(id);
	return <>{data?.virtual_key?.name || id}</>;
}

function CatalogCard({ canManage }: { canManage: boolean }) {
	const { data: plugins, isLoading } = useGetPluginsQuery();
	const [createPlugin, { isLoading: creating }] = useCreatePluginMutation();
	const [updatePlugin, { isLoading: updating }] = useUpdatePluginMutation();
	const plugin = plugins?.find((p) => p.name === ALIAS_CATALOG_PLUGIN);
	const listed = !!plugin?.enabled;
	const aliasesOnly = !!plugin?.config?.aliases_only;
	const misplaced = !!plugin && plugin.placement !== CATALOG_PLACEMENT;
	const busy = creating || updating || isLoading;

	const save = async (enabled: boolean, config: { aliases_only: boolean }) => {
		try {
			if (plugin) {
				await updatePlugin({
					name: ALIAS_CATALOG_PLUGIN,
					data: { enabled, config, placement: CATALOG_PLACEMENT, order: plugin.order },
				}).unwrap();
			} else {
				// A compiled-in plugin needs no path; the request type insists on one.
				await createPlugin({ name: ALIAS_CATALOG_PLUGIN, enabled, config, placement: CATALOG_PLACEMENT } as CreatePluginRequest).unwrap();
			}
			toast.success("Catalog settings saved");
		} catch (err) {
			toast.error(getErrorMessage(err));
		}
	};

	return (
		<Card className="mb-4" data-testid="alias-catalog-card">
			<CardHeader>
				<CardTitle className="text-base">Model catalog</CardTitle>
				<CardDescription>What clients see in /v1/models. Requests to models that are not listed still work.</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="flex items-center justify-between gap-4">
					<div>
						<p className="text-sm font-medium">List aliases</p>
						<p className="text-muted-foreground text-xs">Adds one row per enabled alias, with the metadata of its main target.</p>
					</div>
					<Switch
						checked={listed}
						disabled={!canManage || busy}
						onCheckedChange={(on) => save(on, { aliases_only: on && aliasesOnly })}
						data-testid="alias-catalog-list-switch"
					/>
				</div>
				<div className="flex items-center justify-between gap-4">
					<div>
						<p className="text-sm font-medium">Hide every other model</p>
						<p className="text-muted-foreground text-xs">Lists aliases only. Provider models drop out of /v1/models.</p>
					</div>
					<Switch
						checked={listed && aliasesOnly}
						disabled={!canManage || busy || !listed}
						onCheckedChange={(on) => save(true, { aliases_only: on })}
						data-testid="alias-catalog-only-switch"
					/>
				</div>
				{misplaced && (
					<div className="flex items-center justify-between gap-4 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
						<span className="flex items-center gap-2">
							<TriangleAlert className="h-4 w-4 shrink-0 text-amber-600" />
							The plugin runs before other plugins fill in model metadata, so alias rows may miss it.
						</span>
						<Button size="sm" variant="outline" disabled={!canManage || busy} onClick={() => save(listed, { aliases_only: aliasesOnly })}>
							Fix
						</Button>
					</div>
				)}
			</CardContent>
		</Card>
	);
}

export function AliasesView() {
	const canCreate = useRbac(RbacResource.RoutingRules, RbacOperation.Create);
	const canUpdate = useRbac(RbacResource.RoutingRules, RbacOperation.Update);
	const canDelete = useRbac(RbacResource.RoutingRules, RbacOperation.Delete);
	const canManagePlugins = useRbac(RbacResource.Plugins, RbacOperation.Update);

	// No paging arguments: the API then returns every rule, which slug and priority checks need.
	const { data, isLoading, error, refetch } = useGetRoutingRulesQuery(undefined, { pollingInterval: POLLING_INTERVAL });
	const [updateRule] = useUpdateRoutingRuleMutation();
	const [deleteRule, { isLoading: deleting }] = useDeleteRoutingRuleMutation();

	const [sheetOpen, setSheetOpen] = useState(false);
	const [editing, setEditing] = useState<Alias | null>(null);
	const [deleting_, setDeleting] = useState<Alias | null>(null);

	const rules = useMemo(() => data?.rules ?? [], [data]);
	const { aliases, unreadable } = useMemo(() => {
		const aliases: Alias[] = [];
		const unreadable: RoutingRule[] = [];
		for (const rule of rules) {
			if (!isAliasNamed(rule)) continue;
			const alias = ruleToAlias(rule);
			if (alias) aliases.push(alias);
			else unreadable.push(rule);
		}
		aliases.sort((a, b) => a.slug.localeCompare(b.slug) || a.scope.localeCompare(b.scope));
		return { aliases, unreadable };
	}, [rules]);

	const openNew = () => {
		setEditing(null);
		setSheetOpen(true);
	};

	const toggle = async (alias: Alias, enabled: boolean) => {
		try {
			await updateRule({ id: alias.ruleId!, data: { enabled } }).unwrap();
		} catch (err) {
			toast.error(getErrorMessage(err));
		}
	};

	const confirmDelete = async () => {
		if (!deleting_?.ruleId) return;
		try {
			await deleteRule(deleting_.ruleId).unwrap();
			toast.success(`Alias ${deleting_.slug} deleted`);
		} catch (err) {
			toast.error(getErrorMessage(err));
		}
		setDeleting(null);
	};

	if (showLoadError(error, data)) {
		return <LoadErrorView entity="aliases" error={error} onRetry={() => void refetch()} testId="aliases-load-error" />;
	}

	return (
		<div className="flex flex-col overflow-y-auto" data-testid="aliases-view">
			<PageTitle>Model names clients can call, each routed to one or more targets with ordered fallbacks.</PageTitle>

			<CatalogCard canManage={canManagePlugins} />

			<Card>
				<CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
					<div>
						<CardTitle className="text-base">Aliases</CardTitle>
						<CardDescription>
							Each alias is a routing rule named <code>alias/&lt;slug&gt;</code>. Calling <code>provider/slug</code> bypasses it.
						</CardDescription>
					</div>
					{canCreate && (
						<Button size="sm" onClick={openNew} data-testid="alias-new">
							<Plus className="h-4 w-4" /> New alias
						</Button>
					)}
				</CardHeader>
				<CardContent>
					{!isLoading && aliases.length === 0 ? (
						<div className="text-muted-foreground flex flex-col items-center gap-3 py-12 text-center" data-testid="aliases-empty">
							<Tags className="h-12 w-12" strokeWidth={1} />
							<p className="text-sm">No aliases yet. Create one to give clients a stable model name with fallbacks.</p>
						</div>
					) : (
						<Table data-testid="aliases-table">
							<TableHeader>
								<TableRow>
									<TableHead>Slug</TableHead>
									<TableHead>Targets</TableHead>
									<TableHead>Fallbacks</TableHead>
									<TableHead>Scope</TableHead>
									<TableHead className="w-20">Enabled</TableHead>
									<TableHead className="w-24" />
								</TableRow>
							</TableHeader>
							<TableBody>
								{aliases.map((alias) => {
									const primary = primaryTarget(alias);
									const total = alias.targets.reduce((s, t) => s + t.weight, 0) || 1;
									return (
										<TableRow key={alias.ruleId} data-testid={`alias-row-${alias.slug}`}>
											<TableCell className="align-top">
												<div className="font-mono text-sm font-medium">{alias.slug}</div>
												{alias.description && <div className="text-muted-foreground max-w-64 truncate text-xs">{alias.description}</div>}
											</TableCell>
											<TableCell className="align-top">
												<div className="flex flex-col gap-1">
													{alias.targets.map((t, i) => (
														<span key={i} className="flex items-center gap-2 font-mono text-xs">
															{t.provider}/{t.model}
															{alias.targets.length > 1 && (
																<span className="text-muted-foreground">{Math.round((t.weight / total) * 100)}%</span>
															)}
															{alias.targets.length > 1 && t === primary && (
																<Badge variant="secondary" className="px-1 py-0 text-[10px]">
																	listed
																</Badge>
															)}
														</span>
													))}
												</div>
											</TableCell>
											<TableCell className="align-top">
												{alias.fallbacks.length === 0 ? (
													<span className="text-muted-foreground text-xs">None</span>
												) : (
													<ol className="flex flex-col gap-1">
														{alias.fallbacks.map((f, i) => (
															<li key={i} className="font-mono text-xs">
																<span className="text-muted-foreground">{i + 1}.</span> {f.provider}/{f.model}
															</li>
														))}
													</ol>
												)}
											</TableCell>
											<TableCell className="align-top text-sm">
												{alias.scope === "global" ? "Everyone" : <VirtualKeyName id={alias.scopeId} />}
											</TableCell>
											<TableCell className="align-top">
												<Switch
													checked={alias.enabled}
													disabled={!canUpdate}
													onCheckedChange={(on) => toggle(alias, on)}
													aria-label={`Enable ${alias.slug}`}
												/>
											</TableCell>
											<TableCell className="text-right align-top">
												{canUpdate && (
													<Button
														variant="ghost"
														size="sm"
														aria-label={`Edit ${alias.slug}`}
														onClick={() => {
															setEditing(alias);
															setSheetOpen(true);
														}}
													>
														<Pencil className="h-4 w-4" />
													</Button>
												)}
												{canDelete && (
													<Button variant="ghost" size="sm" aria-label={`Delete ${alias.slug}`} onClick={() => setDeleting(alias)}>
														<Trash2 className="h-4 w-4" />
													</Button>
												)}
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>

			{unreadable.length > 0 && (
				<Card className="mt-4" data-testid="aliases-unreadable">
					<CardHeader>
						<CardTitle className="flex items-center gap-2 text-base">
							<TriangleAlert className="h-4 w-4 text-amber-600" /> Rules this panel can't edit
						</CardTitle>
						<CardDescription>
							These rules are named like aliases but were changed elsewhere: another condition, a pinned key, a team scope or chaining. They
							still route, but are not listed in /v1/models. Edit them on the Routing Rules page.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-2">
						{unreadable.map((rule) => (
							<div key={rule.id} className="flex items-center justify-between gap-4 rounded-md border p-3 text-sm">
								<div className="min-w-0">
									<div className="font-mono font-medium">{rule.name}</div>
									<div className="text-muted-foreground truncate font-mono text-xs">{rule.cel_expression}</div>
								</div>
								<Button variant="outline" size="sm" asChild>
									<Link to="/workspace/routing-rules">
										Routing Rules <ArrowUpRight className="h-3 w-3" />
									</Link>
								</Button>
							</div>
						))}
					</CardContent>
				</Card>
			)}

			<AliasSheet open={sheetOpen} onOpenChange={setSheetOpen} editing={editing} rules={rules} />

			<AlertDialog open={!!deleting_} onOpenChange={(open) => !open && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete alias {deleting_?.slug}?</AlertDialogTitle>
						<AlertDialogDescription>
							Its routing rule is deleted. Clients calling {deleting_?.slug} will get an error unless a provider serves a model by that
							name.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction onClick={confirmDelete} disabled={deleting} data-testid="alias-delete-confirm">
							Delete
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}