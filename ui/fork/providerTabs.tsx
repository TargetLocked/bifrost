/**
 * Fork-only tabs of the provider config sheet (app/workspace/providers/dialogs/providerConfigSheet.tsx).
 *
 * The sheet places `trigger` first inside its TabsList and `panel` before its first
 * TabsContent, so upstream's own tab list and panels stay untouched and a rebase never
 * has to merge into them. TabsList reads `value` and the label straight off its child
 * elements, so the trigger must be a TabsTrigger element, not a component wrapping one.
 */

import { OpenCodeGoFormFragment } from "@/app/workspace/providers/fragments/opencodeGoFormFragment";
import { TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { useGetPluginsQuery } from "@/lib/store/apis/pluginsApi";
import type { ModelProvider } from "@/lib/types/config";
import type { ReactElement } from "react";
import { isOpenCodeGoProvider, OPENCODE_GO_PLUGIN } from "./opencodeGo";

export interface ForkProviderTabs {
	trigger: ReactElement | null;
	panel: ReactElement | null;
}

const NONE: ForkProviderTabs = { trigger: null, panel: null };

export function useForkProviderTabs(provider: ModelProvider, show: boolean): ForkProviderTabs {
	const { data: plugins } = useGetPluginsQuery(undefined, { skip: !show });
	const config = plugins?.find((p) => p.name === OPENCODE_GO_PLUGIN)?.config;
	if (!isOpenCodeGoProvider(provider, config)) return NONE;
	return {
		trigger: (
			<TabsTrigger
				key="opencode-go"
				value="opencode-go"
				data-testid="provider-tab-opencode-go"
				className="flex-none px-3 whitespace-nowrap"
			>
				OpenCode Go
			</TabsTrigger>
		),
		panel: (
			<TabsContent value="opencode-go">
				<OpenCodeGoFormFragment provider={provider} />
			</TabsContent>
		),
	};
}