// fork: settings of the opencode-go-router plugin, shown as a tab of the OpenCode Go provider.
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ProviderSelector } from "@/components/ui/providerSelector";
import { Switch } from "@/components/ui/switch";
import {
	OPENCODE_GO_DEFAULTS,
	OPENCODE_GO_PLUGIN,
	NO_PROVIDER,
	configToForm,
	formToConfig,
	validateForm,
	type OpenCodeGoForm,
} from "@/fork/opencodeGo";
import { getErrorMessage, setProviderFormDirtyState, useAppDispatch } from "@/lib/store";
import { useCreatePluginMutation, useGetPluginsQuery, useUpdatePluginMutation } from "@/lib/store/apis/pluginsApi";
import type { ModelProvider } from "@/lib/types/config";
import type { CreatePluginRequest } from "@/lib/types/plugins";
import { RbacOperation, RbacResource, useRbac } from "@enterprise/lib";
import { AlertTriangle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

interface Props {
	provider: ModelProvider;
}

const STATUS_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
	active: "default",
	error: "destructive",
};

function Field({ label, help, error, children }: { label: string; help: string; error?: string; children: React.ReactNode }) {
	return (
		<div className="space-y-1.5">
			<Label>{label}</Label>
			{children}
			<p className="text-muted-foreground text-xs">{help}</p>
			{error && <p className="text-destructive text-xs">{error}</p>}
		</div>
	);
}

function ToggleRow({
	label,
	help,
	checked,
	disabled,
	onChange,
	testId,
}: {
	label: string;
	help: string;
	checked: boolean;
	disabled: boolean;
	onChange: (v: boolean) => void;
	testId: string;
}) {
	return (
		<div className="flex items-center justify-between space-x-2">
			<div className="space-y-0.5">
				<Label>{label}</Label>
				<p className="text-muted-foreground text-xs">{help}</p>
			</div>
			<Switch data-testid={testId} size="md" checked={checked} disabled={disabled} onCheckedChange={onChange} />
		</div>
	);
}

export function OpenCodeGoFormFragment({ provider }: Props) {
	const dispatch = useAppDispatch();
	const canCreate = useRbac(RbacResource.Plugins, RbacOperation.Create);
	const canUpdate = useRbac(RbacResource.Plugins, RbacOperation.Update);
	const { data: plugins, isLoading, refetch } = useGetPluginsQuery();
	const [createPlugin, { isLoading: creating }] = useCreatePluginMutation();
	const [updatePlugin, { isLoading: updating }] = useUpdatePluginMutation();
	const plugin = plugins?.find((p) => p.name === OPENCODE_GO_PLUGIN);
	const canSave = plugin ? canUpdate : canCreate;

	const initial = useMemo(() => configToForm(plugin?.enabled ?? false, plugin?.config), [plugin?.enabled, plugin?.config]);
	const [form, setForm] = useState<OpenCodeGoForm>(initial);
	useEffect(() => setForm(initial), [initial]);

	const dirty = JSON.stringify(form) !== JSON.stringify(initial);
	useEffect(() => {
		dispatch(setProviderFormDirtyState(dirty));
	}, [dirty, dispatch]);

	const errors = validateForm(form);
	const valid = Object.keys(errors).length === 0;
	const set = <K extends keyof OpenCodeGoForm>(key: K, value: OpenCodeGoForm[K]) => setForm((f) => ({ ...f, [key]: value }));
	const routedExtras = [{ value: NO_PROVIDER, label: `None: keep them on ${provider.name}` }];

	const onSave = async () => {
		const config = formToConfig(form, provider.name, plugin?.config);
		try {
			if (plugin) {
				await updatePlugin({
					name: OPENCODE_GO_PLUGIN,
					data: { enabled: form.enabled, config, placement: plugin.placement, order: plugin.order },
				}).unwrap();
			} else {
				await createPlugin({ name: OPENCODE_GO_PLUGIN, enabled: form.enabled, config } as CreatePluginRequest).unwrap();
			}
			toast.success("OpenCode Go settings saved");
			refetch();
		} catch (err) {
			toast.error("Could not save the OpenCode Go settings", { description: getErrorMessage(err) });
		}
	};

	const status = plugin?.status?.status;
	const logs = plugin?.status?.logs ?? [];
	const busy = creating || updating;
	const locked = !canSave || busy;

	return (
		<div className="space-y-6 px-4 md:px-6" data-testid="provider-config-opencode-go-content">
			<div className="flex items-center justify-between gap-2">
				<div className="space-y-0.5">
					<div className="text-sm font-medium">opencode-go-router</div>
					<p className="text-muted-foreground text-xs">
						Routes each OpenCode Go model to the API it is served on, keeps a stable session header, and fills in model details in
						/v1/models.
					</p>
				</div>
				{!isLoading && (
					<Badge variant={plugin ? (STATUS_VARIANT[status ?? ""] ?? "secondary") : "outline"} data-testid="opencode-go-plugin-status">
						{plugin ? (status ?? "unknown") : "not set up"}
					</Badge>
				)}
			</div>

			{status === "error" && logs.length > 0 && (
				<Alert variant="destructive">
					<AlertTriangle className="h-4 w-4" />
					<AlertDescription>
						<ul className="list-disc space-y-1 pl-4 text-xs">
							{logs.map((line, i) => (
								// Log lines can repeat, so the index keeps keys unique.
								<li key={`${i}-${line}`}>{line}</li>
							))}
						</ul>
					</AlertDescription>
				</Alert>
			)}

			<ToggleRow
				label="Enable the router"
				help="Turns the plugin on for every request. Off, OpenCode Go requests pass through unchanged."
				checked={form.enabled}
				disabled={locked}
				onChange={(v) => set("enabled", v)}
				testId="opencode-go-enabled-switch"
			/>

			<div className="space-y-4">
				<Field
					label="Messages models go to"
					help="The Anthropic-type custom provider that serves models OpenCode recommends the Messages API for."
				>
					<ProviderSelector
						value={form.messagesProvider}
						onChange={(v: string) => set("messagesProvider", v)}
						extraOptions={routedExtras}
						filter={(p) => p.name !== provider.name}
						disabled={locked}
						noPortal
						data-testid="opencode-go-messages-provider"
					/>
				</Field>
				<Field label="Gemini models go to" help="The Gemini-type custom provider that serves generate-content models.">
					<ProviderSelector
						value={form.googleProvider}
						onChange={(v: string) => set("googleProvider", v)}
						extraOptions={routedExtras}
						filter={(p) => p.name !== provider.name}
						disabled={locked}
						noPortal
						data-testid="opencode-go-google-provider"
					/>
				</Field>
			</div>

			<div className="space-y-4">
				<ToggleRow
					label="New session per request"
					help="Sends a fresh x-opencode-session to requests that carry no session of their own, instead of a shared default."
					checked={form.perRequestSession}
					disabled={locked}
					onChange={(v) => set("perRequestSession", v)}
					testId="opencode-go-per-request-session-switch"
				/>
				{!form.perRequestSession && (
					<Field
						label="Default session"
						help="Used when a request carries no session. It is prefixed with the virtual key ID, so tenants never share one."
						error={errors.session}
					>
						<Input
							value={form.session}
							onChange={(e) => set("session", e.target.value)}
							disabled={locked}
							data-testid="opencode-go-session-input"
						/>
					</Field>
				)}
			</div>

			<div className="space-y-4">
				<ToggleRow
					label="Fill in model details"
					help="Adds OpenCode's names, limits, pricing and modalities to the OpenCode Go rows of /v1/models."
					checked={form.enrichModels}
					disabled={locked}
					onChange={(v) => set("enrichModels", v)}
					testId="opencode-go-enrich-switch"
				/>
				<ToggleRow
					label="Hide the routed providers' rows"
					help="Drops the custom providers' own rows from /v1/models, since their models are already listed here."
					checked={form.hideRoutedProviders}
					disabled={locked}
					onChange={(v) => set("hideRoutedProviders", v)}
					testId="opencode-go-hide-routed-switch"
				/>
			</div>

			<div className="space-y-4">
				<Field label="Model list URL" help="Where the model list is read from. Leave empty for the default." error={errors.modelsUrl}>
					<Input
						value={form.modelsUrl}
						placeholder={OPENCODE_GO_DEFAULTS.modelsUrl}
						onChange={(e) => set("modelsUrl", e.target.value)}
						disabled={locked}
						data-testid="opencode-go-models-url-input"
					/>
				</Field>
				<Field
					label="Refresh interval (seconds)"
					help="How often the model list is fetched again. Leave empty for the default."
					error={errors.refreshSeconds}
				>
					<Input
						inputMode="numeric"
						value={form.refreshSeconds}
						placeholder={String(OPENCODE_GO_DEFAULTS.refreshSeconds)}
						onChange={(e) => set("refreshSeconds", e.target.value)}
						disabled={locked}
						data-testid="opencode-go-refresh-input"
					/>
				</Field>
			</div>

			<div className="flex justify-end space-x-2 pb-6">
				<Button
					type="button"
					onClick={onSave}
					disabled={!(dirty || !plugin) || !valid || locked}
					isLoading={busy}
					data-testid="opencode-go-save-button"
				>
					{plugin ? "Save OpenCode Go settings" : "Set up the router"}
				</Button>
			</div>
		</div>
	);
}