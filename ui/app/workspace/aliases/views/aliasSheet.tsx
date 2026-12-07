/**
 * Create/edit sheet for one alias (fork-only). Saves the alias as a routing rule.
 * UI copy is English-only: the fork keeps upstream's locale catalogs untouched.
 */

import { VirtualKeySelector } from "@/components/entitySelectors/virtualKeySelector";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ModelSelector } from "@/components/ui/modelSelector";
import { ProviderSelector } from "@/components/ui/providerSelector";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { getErrorMessage } from "@/lib/store";
import { useCreateRoutingRuleMutation, useUpdateRoutingRuleMutation } from "@/lib/store/apis/routingRulesApi";
import type { RoutingRule } from "@/lib/types/routingRules";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	type Alias,
	type AliasFallback,
	type AliasScope,
	type AliasTarget,
	aliasToRuleRequest,
	emptyAlias,
	nextFreePriority,
	validateAlias,
} from "../lib/alias";

interface AliasSheetProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The alias to edit; null creates a new one. */
	editing: Alias | null;
	/** Every routing rule, to check slug clashes and pick a free priority. */
	rules: RoutingRule[];
}

export function AliasSheet({ open, onOpenChange, editing, rules }: AliasSheetProps) {
	const [alias, setAlias] = useState<Alias>(emptyAlias());
	const [submitted, setSubmitted] = useState(false);
	const [createRule, { isLoading: creating }] = useCreateRoutingRuleMutation();
	const [updateRule, { isLoading: updating }] = useUpdateRoutingRuleMutation();

	useEffect(() => {
		if (open) {
			setAlias(editing ? structuredClone(editing) : emptyAlias());
			setSubmitted(false);
		}
	}, [open, editing]);

	const errors = useMemo(() => validateAlias(alias, rules), [alias, rules]);
	const hasErrors = Object.keys(errors).length > 0;
	const shown = submitted ? errors : {};

	const patch = (changes: Partial<Alias>) => setAlias((a) => ({ ...a, ...changes }));
	const patchTarget = (i: number, changes: Partial<AliasTarget>) =>
		setAlias((a) => ({ ...a, targets: a.targets.map((t, j) => (j === i ? { ...t, ...changes } : t)) }));
	const patchFallback = (i: number, changes: Partial<AliasFallback>) =>
		setAlias((a) => ({ ...a, fallbacks: a.fallbacks.map((f, j) => (j === i ? { ...f, ...changes } : f)) }));
	const moveFallback = (i: number, by: number) =>
		setAlias((a) => {
			const next = [...a.fallbacks];
			const j = i + by;
			if (j < 0 || j >= next.length) return a;
			[next[i], next[j]] = [next[j], next[i]];
			return { ...a, fallbacks: next };
		});

	const save = async () => {
		setSubmitted(true);
		if (hasErrors) return;
		// Keep the stored priority unless the alias moved to another scope, where it may be taken.
		const sameScope = editing && editing.scope === alias.scope && editing.scopeId === alias.scopeId && editing.priority !== undefined;
		const priority = sameScope ? editing.priority! : nextFreePriority(rules, alias.scope, alias.scopeId, editing?.ruleId);
		const body = aliasToRuleRequest(alias, priority);
		try {
			if (editing?.ruleId) {
				await updateRule({ id: editing.ruleId, data: body }).unwrap();
				toast.success(`Alias ${alias.slug} updated`);
			} else {
				await createRule(body).unwrap();
				toast.success(`Alias ${alias.slug} created`);
			}
			onOpenChange(false);
		} catch (err) {
			toast.error(getErrorMessage(err));
		}
	};

	const totalWeight = alias.targets.reduce((s, t) => s + (t.weight > 0 ? t.weight : 0), 0);

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent className="flex w-full min-w-1/2 flex-col gap-0 overflow-x-hidden p-0 pt-4" data-testid="alias-sheet">
				<SheetHeader className="flex flex-col items-start py-4" headerClassName="mb-0 sticky -top-4 bg-card z-10 px-4 md:px-8">
					<SheetTitle>{editing ? `Edit alias ${editing.slug}` : "New alias"}</SheetTitle>
					<SheetDescription>
						Clients call the slug as a bare model name. It is saved as a routing rule and listed in /v1/models when the alias-catalog plugin
						is on.
					</SheetDescription>
				</SheetHeader>

				<div className="flex-1 space-y-6 px-4 pb-6 md:px-8">
					<div className="space-y-2">
						<Label htmlFor="alias-slug">Slug</Label>
						<Input
							id="alias-slug"
							value={alias.slug}
							placeholder="free-chat"
							onChange={(e) => patch({ slug: e.target.value.trim() })}
							aria-invalid={!!shown.slug}
							data-testid="alias-slug-input"
						/>
						{shown.slug && <p className="text-destructive text-sm">{shown.slug}</p>}
					</div>

					<div className="space-y-2">
						<Label htmlFor="alias-description">Description</Label>
						<Textarea
							id="alias-description"
							value={alias.description}
							rows={2}
							placeholder="Shown as the model description in /v1/models"
							onChange={(e) => patch({ description: e.target.value })}
						/>
					</div>

					<Separator />

					<div className="space-y-3">
						<div className="flex items-center justify-between">
							<div>
								<Label>Targets</Label>
								<p className="text-muted-foreground text-xs">
									Traffic is split by weight. The heaviest target is the one listed in /v1/models.
								</p>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => patch({ targets: [...alias.targets, { provider: "", model: "", weight: 1 }] })}
								data-testid="alias-add-target"
							>
								<Plus className="h-4 w-4" /> Target
							</Button>
						</div>
						{alias.targets.map((t, i) => (
							<div key={i} className="flex items-center gap-2" data-testid={`alias-target-${i}`}>
								<div className="w-44 shrink-0">
									<ProviderSelector
										value={t.provider}
										onChange={(provider: string) => patchTarget(i, { provider, model: "" })}
										placeholder="Provider"
										className="!h-9 !min-h-9"
										noPortal
									/>
								</div>
								<div className="min-w-0 flex-1">
									<ModelSelector
										provider={t.provider || undefined}
										value={t.model}
										onChange={(model) => patchTarget(i, { model })}
										placeholder="Model"
										allowCustomModel
										unfiltered
										disabled={!t.provider}
										className="!h-9 !min-h-9 w-full"
									/>
								</div>
								<Input
									type="number"
									min={0}
									step="any"
									className="h-9 w-20"
									aria-label="Weight"
									value={Number.isFinite(t.weight) ? t.weight : ""}
									onChange={(e) => patchTarget(i, { weight: e.target.value === "" ? NaN : Number(e.target.value) })}
								/>
								<span className="text-muted-foreground w-12 text-right text-xs tabular-nums">
									{totalWeight > 0 && t.weight > 0 ? `${Math.round((t.weight / totalWeight) * 100)}%` : "0%"}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label="Remove target"
									disabled={alias.targets.length === 1}
									onClick={() => patch({ targets: alias.targets.filter((_, j) => j !== i) })}
								>
									<Trash2 className="h-4 w-4" />
								</Button>
							</div>
						))}
						{shown.targets && <p className="text-destructive text-sm">{shown.targets}</p>}
					</div>

					<div className="space-y-3">
						<div className="flex items-center justify-between">
							<div>
								<Label>Fallbacks</Label>
								<p className="text-muted-foreground text-xs">Tried in order when the target fails.</p>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => patch({ fallbacks: [...alias.fallbacks, { provider: "", model: "" }] })}
								data-testid="alias-add-fallback"
							>
								<Plus className="h-4 w-4" /> Fallback
							</Button>
						</div>
						{alias.fallbacks.length === 0 && <p className="text-muted-foreground text-sm">No fallbacks.</p>}
						{alias.fallbacks.map((f, i) => (
							<div key={i} className="flex items-center gap-2" data-testid={`alias-fallback-${i}`}>
								<span className="text-muted-foreground w-5 text-right text-xs tabular-nums">{i + 1}.</span>
								<div className="w-44 shrink-0">
									<ProviderSelector
										value={f.provider}
										onChange={(provider: string) => patchFallback(i, { provider, model: "" })}
										placeholder="Provider"
										className="!h-9 !min-h-9"
										noPortal
									/>
								</div>
								<div className="min-w-0 flex-1">
									<ModelSelector
										provider={f.provider || undefined}
										value={f.model}
										onChange={(model) => patchFallback(i, { model })}
										placeholder="Model"
										allowCustomModel
										unfiltered
										disabled={!f.provider}
										className="!h-9 !min-h-9 w-full"
									/>
								</div>
								<Button type="button" variant="ghost" size="sm" aria-label="Move up" disabled={i === 0} onClick={() => moveFallback(i, -1)}>
									<ArrowUp className="h-4 w-4" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label="Move down"
									disabled={i === alias.fallbacks.length - 1}
									onClick={() => moveFallback(i, 1)}
								>
									<ArrowDown className="h-4 w-4" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label="Remove fallback"
									onClick={() => patch({ fallbacks: alias.fallbacks.filter((_, j) => j !== i) })}
								>
									<Trash2 className="h-4 w-4" />
								</Button>
							</div>
						))}
						{shown.fallbacks && <p className="text-destructive text-sm">{shown.fallbacks}</p>}
					</div>

					<Separator />

					<div className="grid grid-cols-2 gap-4">
						<div className="space-y-2">
							<Label>Scope</Label>
							<Select value={alias.scope} onValueChange={(scope) => patch({ scope: scope as AliasScope, scopeId: "" })}>
								<SelectTrigger className="w-full" data-testid="alias-scope-select">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="global">Everyone</SelectItem>
									<SelectItem value="virtual_key">One virtual key</SelectItem>
								</SelectContent>
							</Select>
						</div>
						{alias.scope === "virtual_key" && (
							<div className="space-y-2">
								<Label>Virtual key</Label>
								<VirtualKeySelector value={alias.scopeId} onChange={(scopeId) => patch({ scopeId })} />
								{shown.scope && <p className="text-destructive text-sm">{shown.scope}</p>}
							</div>
						)}
					</div>

					<div className="flex items-center justify-between rounded-lg border p-3">
						<div>
							<Label htmlFor="alias-enabled">Enabled</Label>
							<p className="text-muted-foreground text-xs">A disabled alias neither routes nor appears in /v1/models.</p>
						</div>
						<Switch id="alias-enabled" checked={alias.enabled} onCheckedChange={(enabled) => patch({ enabled })} />
					</div>
				</div>

				<div className="bg-background sticky bottom-0 flex justify-end gap-2 border-t p-4">
					<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button type="button" onClick={save} disabled={creating || updating} data-testid="alias-save">
						{editing ? "Save" : "Create alias"}
					</Button>
				</div>
			</SheetContent>
		</Sheet>
	);
}