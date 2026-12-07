import { describe, expect, it } from "vitest";
import { configToForm, formToConfig, isOpenCodeGoProvider, NO_PROVIDER, OPENCODE_GO_DEFAULTS, validateForm } from "./opencodeGo";

describe("isOpenCodeGoProvider", () => {
	it("matches the default provider name", () => {
		expect(isOpenCodeGoProvider({ name: "opencode-go" } as never, null)).toBe(true);
	});
	it("matches the provider named in the plugin config", () => {
		expect(isOpenCodeGoProvider({ name: "ocg" } as never, { provider: "ocg" })).toBe(true);
		expect(isOpenCodeGoProvider({ name: "opencode-go" } as never, { provider: "ocg" })).toBe(false);
	});
	it("matches a provider pointed at OpenCode Go", () => {
		expect(isOpenCodeGoProvider({ name: "x", network_config: { base_url: "https://opencode.ai/inference/go/openai" } } as never, {})).toBe(
			true,
		);
	});
	it("never matches the routed custom providers", () => {
		expect(
			isOpenCodeGoProvider(
				{
					name: "opencode-go",
					custom_provider_config: { base_provider_type: "anthropic" },
					network_config: { base_url: "https://opencode.ai/inference/go/anthropic" },
				} as never,
				{},
			),
		).toBe(false);
	});
});

describe("configToForm / formToConfig", () => {
	it("reads a null config as all defaults and saves it back as an empty config", () => {
		const form = configToForm(true, null);
		expect(form).toMatchObject({
			enabled: true,
			messagesProvider: OPENCODE_GO_DEFAULTS.messagesProvider,
			googleProvider: OPENCODE_GO_DEFAULTS.googleProvider,
			session: "default",
			perRequestSession: false,
			enrichModels: true,
			hideRoutedProviders: true,
		});
		expect(formToConfig(form, "opencode-go", null)).toEqual({});
	});

	it("round-trips every setting", () => {
		const config = {
			provider: "ocg",
			models_url: "https://mirror.example/models",
			refresh_interval_seconds: 120,
			messages_provider: "",
			google_provider: "my-gemini",
			default_session: "team",
			enrich_models: false,
			hide_routed_providers: false,
		};
		const form = configToForm(false, config);
		expect(form.messagesProvider).toBe(NO_PROVIDER);
		expect(formToConfig(form, "ocg", config)).toEqual(config);
	});

	it("stores a per-request session as an empty default_session", () => {
		const form = { ...configToForm(true, {}), perRequestSession: true };
		expect(formToConfig(form, "opencode-go", {})).toEqual({ default_session: "" });
		expect(configToForm(true, { default_session: "" }).perRequestSession).toBe(true);
	});

	it("keeps keys the form does not edit and drops values reset to default", () => {
		const existing = { future_option: 1, refresh_interval_seconds: 120 };
		const form = { ...configToForm(true, existing), refreshSeconds: String(OPENCODE_GO_DEFAULTS.refreshSeconds) };
		expect(formToConfig(form, "opencode-go", existing)).toEqual({ future_option: 1 });
	});
});

describe("validateForm", () => {
	const ok = configToForm(true, {});
	it("accepts the defaults", () => {
		expect(validateForm(ok)).toEqual({});
	});
	it("flags a bad URL, a short interval and an empty session", () => {
		expect(validateForm({ ...ok, modelsUrl: "nope" }).modelsUrl).toBeTruthy();
		expect(validateForm({ ...ok, modelsUrl: "ftp://x/y" }).modelsUrl).toBeTruthy();
		expect(validateForm({ ...ok, refreshSeconds: "5" }).refreshSeconds).toBeTruthy();
		expect(validateForm({ ...ok, refreshSeconds: "1.5" }).refreshSeconds).toBeTruthy();
		expect(validateForm({ ...ok, session: " " }).session).toBeTruthy();
		expect(validateForm({ ...ok, session: "", perRequestSession: true })).toEqual({});
	});
});