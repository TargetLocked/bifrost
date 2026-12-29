/**
 * Batch edit (fork-only): one provider order, applied to the model list of every
 * alias. UI copy is English-only.
 */

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RenderProviderIcon, resolveProviderIconKey } from "@/lib/constants/icons";
import { getProviderLabel } from "@/lib/constants/logs";
import { getErrorMessage } from "@/lib/store";
import { useUpdateRoutingRuleMutation } from "@/lib/store/apis/routingRulesApi";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { type Alias, commonProviderOrder, modelsToRuleFields, moveItem, reorderAliases } from "../lib/alias";
import { SortableRow, SortableRows } from "./sortableRows";

interface ProviderOrderSheetProps {
	onClose: () => void;
	aliases: Alias[];
}

/** Mount it only while open: it takes its starting order from the aliases once. */
export function ProviderOrderSheet({ onClose, aliases }: ProviderOrderSheetProps) {
	const [order, setOrder] = useState(() => commonProviderOrder(aliases));
	const [saving, setSaving] = useState(false);
	const [updateRule] = useUpdateRoutingRuleMutation();
	const changed = useMemo(() => reorderAliases(aliases, order), [aliases, order]);

	const apply = async () => {
		setSaving(true);
		let done = 0;
		try {
			for (const alias of changed) {
				await updateRule({ id: alias.ruleId!, data: modelsToRuleFields(alias) }).unwrap();
				done++;
			}
			toast.success(`${done} ${done === 1 ? "alias" : "aliases"} reordered`);
			onClose();
		} catch (err) {
			// Saved aliases drop out of the list below, so applying again continues with the rest.
			toast.error(`${changed[done].slug}: ${getErrorMessage(err)}. ${done} of ${changed.length} aliases were reordered.`);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Sheet open onOpenChange={(open) => !open && !saving && onClose()}>
			<SheetContent className="flex w-full flex-col gap-0 overflow-x-hidden p-0 pt-4" data-testid="provider-order-sheet">
				<SheetHeader className="flex flex-col items-start py-4" headerClassName="mb-0 sticky -top-4 bg-card z-10 px-4 md:px-8">
					<SheetTitle>Sort providers in all aliases</SheetTitle>
					<SheetDescription>
						Drag the providers into the order you want. Each alias's models are sorted to match; models of the same provider keep their
						order.
					</SheetDescription>
				</SheetHeader>

				<div className="flex-1 space-y-6 px-4 pb-6 md:px-8">
					<div className="space-y-2">
						<SortableRows onMove={(from, to) => setOrder((o) => moveItem(o, from, to))}>
							{order.map((provider, i) => {
								const icon = resolveProviderIconKey(provider);
								return (
									<SortableRow
										key={provider}
										id={provider}
										index={i}
										label={getProviderLabel(provider)}
										className="rounded-md border px-2 py-1.5"
										testId={`provider-order-${provider}`}
									>
										{icon && <RenderProviderIcon provider={icon} size="sm" className="h-4 w-4" />}
										<span className="text-sm">{getProviderLabel(provider)}</span>
									</SortableRow>
								);
							})}
						</SortableRows>
					</div>

					<div className="space-y-3" data-testid="provider-order-preview">
						<Label>
							{changed.length === 0 ? "No alias changes with this order" : `Changes ${changed.length} of ${aliases.length} aliases`}
						</Label>
						{changed.map((alias) => (
							<div key={alias.ruleId} className="rounded-md border p-3">
								<div className="font-mono text-sm font-medium">{alias.slug}</div>
								<ol className="mt-1 flex flex-col gap-1">
									{alias.models.map((m, i) => (
										<li key={i} className="font-mono text-xs">
											<span className="text-muted-foreground">{i + 1}.</span> {m.provider}/{m.model}
										</li>
									))}
								</ol>
							</div>
						))}
					</div>
				</div>

				<div className="bg-background sticky bottom-0 flex justify-end gap-2 border-t p-4">
					<Button type="button" variant="outline" onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button type="button" onClick={apply} disabled={saving || changed.length === 0} data-testid="provider-order-apply">
						Apply
					</Button>
				</div>
			</SheetContent>
		</Sheet>
	);
}