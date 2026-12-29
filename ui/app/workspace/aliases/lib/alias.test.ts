import { describe, expect, it } from "vitest";
import type { RoutingRule } from "@/lib/types/routingRules";
import {
	aliasCEL,
	aliasToRuleRequest,
	commonProviderOrder,
	emptyAlias,
	modelsToRuleFields,
	moveItem,
	reorderAliases,
	nextFreePriority,
	ruleToAlias,
	validateAlias,
	type Alias,
} from "./alias";

function rule(overrides: Partial<RoutingRule> = {}): RoutingRule {
	return {
		id: "r1",
		name: "alias/free-chat",
		description: "free",
		cel_expression: aliasCEL("free-chat"),
		targets: [{ provider: "openrouter", model: "google/gemma-4-31b-it:free", weight: 1 }],
		fallbacks: ["opencode-go/subq-savant-1.4-free"],
		scope: "global",
		priority: 1000,
		enabled: true,
		chain_rule: false,
		created_at: "",
		updated_at: "",
		...overrides,
	};
}

describe("aliasCEL", () => {
	it("matches the Go plugin's expression", () => {
		expect(aliasCEL("free-chat")).toBe('model == "free-chat" && provider == ""');
	});
});

describe("ruleToAlias", () => {
	it("reads an alias rule", () => {
		const a = ruleToAlias(rule());
		expect(a).toMatchObject({
			ruleId: "r1",
			slug: "free-chat",
			models: [
				{ provider: "openrouter", model: "google/gemma-4-31b-it:free" },
				{ provider: "opencode-go", model: "subq-savant-1.4-free" },
			],
			scope: "global",
			enabled: true,
		});
	});

	it("accepts single quotes and spacing", () => {
		expect(ruleToAlias(rule({ cel_expression: "model=='free-chat'&&provider==''" }))?.slug).toBe("free-chat");
	});

	it("keeps disabled aliases", () => {
		expect(ruleToAlias(rule({ enabled: false }))?.enabled).toBe(false);
	});

	it.each([
		["not alias-named", { name: "free-chat" }],
		["slug mismatch", { name: "alias/other" }],
		["no provider condition", { cel_expression: 'model == "free-chat"' }],
		["extra condition", { cel_expression: 'model == "free-chat" && provider == "" && request_type == "chat"' }],
		["team scope", { scope: "team" as const, scope_id: "t" }],
		["chain rule", { chain_rule: true }],
		["key-pinned target", { targets: [{ provider: "openrouter", model: "m", key_id: "k", weight: 1 }] }],
		["target without model", { targets: [{ provider: "openrouter", weight: 1 }] }],
		["key-pinned fallback", { fallbacks: [{ provider: "openrouter", model: "m", key_id: "k" }] }],
		["no targets", { targets: [] }],
		[
			"a weighted split",
			{
				targets: [
					{ provider: "openrouter", model: "a", weight: 0.7 },
					{ provider: "openrouter", model: "b", weight: 0.3 },
				],
			},
		],
	])("rejects %s", (_name, overrides) => {
		expect(ruleToAlias(rule(overrides as Partial<RoutingRule>))).toBeNull();
	});
});

describe("aliasToRuleRequest", () => {
	it("round-trips through ruleToAlias", () => {
		const alias: Alias = {
			slug: "multi",
			description: "d",
			models: [
				{ provider: "openrouter", model: "a" },
				{ provider: "opencode-go", model: "b" },
				{ provider: "opencode-go", model: "haiku" },
			],
			scope: "virtual_key",
			scopeId: "vk-1",
			enabled: true,
		};
		const req = aliasToRuleRequest(alias, 1001);
		expect(req).toMatchObject({
			name: "alias/multi",
			cel_expression: 'model == "multi" && provider == ""',
			targets: [{ provider: "openrouter", model: "a", weight: 1 }],
			fallbacks: ["opencode-go/b", "opencode-go/haiku"],
			scope: "virtual_key",
			scope_id: "vk-1",
			priority: 1001,
			chain_rule: false,
		});
		const back = ruleToAlias({ ...rule(), ...req, id: "x", scope: "virtual_key" } as RoutingRule);
		expect(back?.slug).toBe("multi");
		expect(back?.scopeId).toBe("vk-1");
		expect(back?.models).toEqual(alias.models);
	});

	it("sends an empty chain for one model, so an update clears the old fallbacks", () => {
		const req = aliasToRuleRequest({ ...emptyAlias(), slug: "x", models: [{ provider: "p", model: "m" }] }, 1000);
		expect(req.fallbacks).toEqual([]);
	});

	it("keeps a first-token timeout set on the Routing Rules page, also when the first model changes", () => {
		const alias = ruleToAlias(rule({ targets: [{ provider: "openrouter", model: "a", weight: 1, ttft_timeout_ms: 1500 }] }))!;
		const req = aliasToRuleRequest({ ...alias, models: [...alias.models].reverse() }, 1000);
		expect(req.targets).toEqual([{ provider: "opencode-go", model: "subq-savant-1.4-free", weight: 1, ttft_timeout_ms: 1500 }]);
		expect(aliasToRuleRequest(ruleToAlias(rule())!, 1000).targets[0]).not.toHaveProperty("ttft_timeout_ms");
	});

	it("omits scope_id for global aliases", () => {
		expect(aliasToRuleRequest({ ...emptyAlias(), slug: "x" }, 1000)).not.toHaveProperty("scope_id");
	});
});

describe("sorting providers in all aliases", () => {
	const alias = (slug: string, ...models: string[]): Alias => ({
		...emptyAlias(),
		slug,
		models: models.map((m) => ({ provider: m.split("/")[0], model: m.split("/")[1] })),
	});
	const names = (a: Alias) => a.models.map((m) => `${m.provider}/${m.model}`);

	it("returns only aliases that change, keeping the order within a provider", () => {
		const aliases = [alias("x", "a/1", "b/1", "a/2", "b/2"), alias("y", "b/1", "a/1"), alias("z", "a/1")];
		const changed = reorderAliases(aliases, ["b", "a"]);
		expect(changed.map((a) => a.slug)).toEqual(["x"]);
		expect(names(changed[0])).toEqual(["b/1", "b/2", "a/1", "a/2"]);
		expect(names(aliases[0])).toEqual(["a/1", "b/1", "a/2", "b/2"]);
	});

	it("puts providers missing from the order last", () => {
		expect(names(reorderAliases([alias("x", "new/1", "other/1", "a/1")], ["a"])[0])).toEqual(["a/1", "new/1", "other/1"]);
	});

	it("starts from the order most aliases use", () => {
		expect(commonProviderOrder([alias("x", "b/1", "a/1"), alias("y", "a/1", "b/1"), alias("z", "a/1", "b/1")])).toEqual(["a", "b"]);
		expect(commonProviderOrder([])).toEqual([]);
	});

	it("reopens without changes after an order was applied", () => {
		const aliases = [alias("x", "c/1"), alias("y", "a/1", "c/1", "b/1"), alias("z", "b/1", "d/1"), alias("w", "d/1", "a/1")];
		const order = ["d", "b", "c", "a"];
		const changed = new Map(reorderAliases(aliases, order).map((a) => [a.slug, a]));
		const applied = aliases.map((a) => changed.get(a.slug) ?? a);
		expect(reorderAliases(applied, commonProviderOrder(applied))).toEqual([]);
	});

	it("sends only the model list, with the first-token timeout", () => {
		expect(modelsToRuleFields({ ...alias("x", "a/1", "b/1"), ttftTimeoutMs: 1500 })).toEqual({
			targets: [{ provider: "a", model: "1", weight: 1, ttft_timeout_ms: 1500 }],
			fallbacks: ["b/1"],
		});
	});

	it("moveItem moves both ways", () => {
		expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
		expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
	});
});

describe("helpers", () => {
	it("nextFreePriority skips taken priorities in the same scope only", () => {
		const rules = [
			rule({ id: "a", priority: 1000 }),
			rule({ id: "b", priority: 1001 }),
			rule({ id: "c", priority: 1002, scope: "virtual_key", scope_id: "vk" }),
		];
		expect(nextFreePriority(rules, "global", "")).toBe(1002);
		expect(nextFreePriority(rules, "global", "", "a")).toBe(1000);
		expect(nextFreePriority(rules, "virtual_key", "vk")).toBe(1000);
	});

	it("validateAlias flags bad slugs, clashes and incomplete models", () => {
		const rules = [rule()];
		expect(validateAlias({ ...emptyAlias(), slug: "a/b" }, rules).slug).toBeTruthy();
		expect(validateAlias({ ...emptyAlias(), slug: "free-chat", models: [{ provider: "p", model: "m" }] }, rules).slug).toBeTruthy();
		expect(validateAlias({ ...emptyAlias(), ruleId: "r1", slug: "free-chat", models: [{ provider: "p", model: "m" }] }, rules)).toEqual({});
		expect(validateAlias({ ...emptyAlias(), slug: "ok" }, rules).models).toBeTruthy();
		expect(validateAlias({ ...emptyAlias(), slug: "ok", models: [] }, rules).models).toBeTruthy();
		expect(
			validateAlias({ ...emptyAlias(), slug: "ok", models: [{ provider: "p", model: "m" }], scope: "virtual_key" }, rules).scope,
		).toBeTruthy();
	});
});