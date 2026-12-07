/**
 * Settings of the opencode-go-router plugin (fork-only), edited from the OpenCode Go
 * provider's config sheet. Defaults and field meanings mirror
 * transports/bifrost-http/plugins/opencodego/plugin.go (Config).
 */

import type { ModelProvider } from "@/lib/types/config";

export const OPENCODE_GO_PLUGIN = "opencode-go-router";
export const OPENCODE_GO_DEFAULTS = {
	provider: "opencode-go",
	modelsUrl: "https://opencode.ai/inference/go/v1/models",
	refreshSeconds: 3600,
	messagesProvider: "opencode-go-anthropic",
	googleProvider: "opencode-go-google",
	session: "default",
} as const;
const OPENCODE_GO_BASE_URL = "opencode.ai/inference/go";

/** Selector value for "leave these models on the built-in provider" (stored as ""). */
export const NO_PROVIDER = "__none__";

export interface OpenCodeGoConfig {
	provider?: string;
	models_url?: string;
	refresh_interval_seconds?: number;
	messages_provider?: string;
	google_provider?: string;
	default_session?: string;
	enrich_models?: boolean;
	hide_routed_providers?: boolean;
	[key: string]: unknown;
}

export interface OpenCodeGoForm {
	enabled: boolean;
	modelsUrl: string;
	refreshSeconds: string;
	messagesProvider: string;
	googleProvider: string;
	session: string;
	perRequestSession: boolean;
	enrichModels: boolean;
	hideRoutedProviders: boolean;
}

function asConfig(config: unknown): OpenCodeGoConfig {
	return config && typeof config === "object" && !Array.isArray(config) ? (config as OpenCodeGoConfig) : {};
}

/**
 * True for the provider the plugin serves: the one its config names (default
 * "opencode-go"), or any non-custom provider pointed at OpenCode Go's API.
 */
export function isOpenCodeGoProvider(
	provider: Pick<ModelProvider, "name" | "custom_provider_config" | "network_config">,
	pluginConfig: unknown,
): boolean {
	if (provider.custom_provider_config) return false;
	const configured = asConfig(pluginConfig).provider || OPENCODE_GO_DEFAULTS.provider;
	if (provider.name === configured) return true;
	return (provider.network_config?.base_url ?? "").includes(OPENCODE_GO_BASE_URL);
}

function routedProvider(value: string | undefined, fallback: string): string {
	if (value === undefined) return fallback;
	return value === "" ? NO_PROVIDER : value;
}

export function configToForm(enabled: boolean, config: unknown): OpenCodeGoForm {
	const c = asConfig(config);
	return {
		enabled,
		modelsUrl: c.models_url ?? "",
		refreshSeconds: c.refresh_interval_seconds ? String(c.refresh_interval_seconds) : "",
		messagesProvider: routedProvider(c.messages_provider, OPENCODE_GO_DEFAULTS.messagesProvider),
		googleProvider: routedProvider(c.google_provider, OPENCODE_GO_DEFAULTS.googleProvider),
		session: c.default_session === undefined || c.default_session === "" ? OPENCODE_GO_DEFAULTS.session : c.default_session,
		perRequestSession: c.default_session === "",
		enrichModels: c.enrich_models ?? true,
		hideRoutedProviders: c.hide_routed_providers ?? true,
	};
}

export interface OpenCodeGoFormErrors {
	modelsUrl?: string;
	refreshSeconds?: string;
	session?: string;
}

export function validateForm(form: OpenCodeGoForm): OpenCodeGoFormErrors {
	const errors: OpenCodeGoFormErrors = {};
	if (form.modelsUrl.trim()) {
		try {
			const u = new URL(form.modelsUrl.trim());
			if (u.protocol !== "https:" && u.protocol !== "http:") errors.modelsUrl = "Use an http or https URL.";
		} catch {
			errors.modelsUrl = "Enter a full URL, or leave it empty for the default.";
		}
	}
	if (form.refreshSeconds.trim()) {
		const n = Number(form.refreshSeconds);
		if (!Number.isInteger(n) || n < 30) errors.refreshSeconds = "Use a whole number of seconds, 30 or more.";
	}
	if (!form.perRequestSession && !form.session.trim()) errors.session = "Enter a session name, or turn on a new session per request.";
	return errors;
}

/**
 * The plugin config to save. Keys this form does not edit are kept, and settings left at
 * their default are omitted, so the plugin's own defaults still apply to them.
 */
export function formToConfig(form: OpenCodeGoForm, providerName: string, existing: unknown): OpenCodeGoConfig {
	const out: OpenCodeGoConfig = { ...asConfig(existing) };
	const set = <K extends keyof OpenCodeGoConfig>(key: K, value: OpenCodeGoConfig[K] | undefined) => {
		if (value === undefined) delete out[key];
		else out[key] = value;
	};

	set("provider", providerName === OPENCODE_GO_DEFAULTS.provider ? undefined : providerName);
	const url = form.modelsUrl.trim();
	set("models_url", url && url !== OPENCODE_GO_DEFAULTS.modelsUrl ? url : undefined);
	const seconds = Number(form.refreshSeconds);
	set("refresh_interval_seconds", form.refreshSeconds.trim() && seconds !== OPENCODE_GO_DEFAULTS.refreshSeconds ? seconds : undefined);
	const routed = (value: string, fallback: string) => (value === NO_PROVIDER ? "" : value === fallback || !value ? undefined : value);
	set("messages_provider", routed(form.messagesProvider, OPENCODE_GO_DEFAULTS.messagesProvider));
	set("google_provider", routed(form.googleProvider, OPENCODE_GO_DEFAULTS.googleProvider));
	const session = form.session.trim();
	set("default_session", form.perRequestSession ? "" : session === OPENCODE_GO_DEFAULTS.session ? undefined : session);
	set("enrich_models", form.enrichModels ? undefined : false);
	set("hide_routed_providers", form.hideRoutedProviders ? undefined : false);
	return out;
}