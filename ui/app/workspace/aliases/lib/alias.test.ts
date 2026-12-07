import { describe, expect, it } from "vitest";
import type { RoutingRule } from "@/lib/types/routingRules";
import {
	aliasCEL,
	aliasToRuleRequest,
	emptyAlias,
	nextFreePriority,
	normalizeWeights,
	primaryTarget,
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
			targets: [{ provider: "openrouter", model: "google/gemma-4-31b-it:free", weight: 1 }],
			fallbacks: [{ provider: "opencode-go", model: "subq-savant-1.4-free" }],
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
	])("rejects %s", (_name, overrides) => {
		expect(ruleToAlias(rule(overrides as Partial<RoutingRule>))).toBeNull();
	});
});

describe("aliasToRuleRequest", () => {
	it("round-trips through ruleToAlias", () => {
		const alias: Alias = {
			slug: "multi",
			description: "d",
			targets: [
				{ provider: "openrouter", model: "a", weight: 3 },
				{ provider: "opencode-go", model: "b", weight: 1 },
			],
			fallbacks: [{ provider: "opencode-go", model: "haiku" }],
			scope: "virtual_key",
			scopeId: "vk-1",
			enabled: true,
		};
		const req = aliasToRuleRequest(alias, 1001);
		expect(req).toMatchObject({
			name: "alias/multi",
			cel_expression: 'model == "multi" && provider == ""',
			fallbacks: ["opencode-go/haiku"],
			scope: "virtual_key",
			scope_id: "vk-1",
			priority: 1001,
			chain_rule: false,
		});
		expect(req.targets.map((t) => t.weight)).toEqual([0.75, 0.25]);
		const back = ruleToAlias({ ...rule(), ...req, id: "x", scope: "virtual_key" } as RoutingRule);
		expect(back?.slug).toBe("multi");
		expect(back?.scopeId).toBe("vk-1");
		expect(back?.fallbacks).toEqual(alias.fallbacks);
	});

	it("omits scope_id for global aliases", () => {
		expect(aliasToRuleRequest({ ...emptyAlias(), slug: "x" }, 1000)).not.toHaveProperty("scope_id");
	});
});

describe("helpers", () => {
	it("primaryTarget picks the heaviest, first on a tie", () => {
		expect(
			primaryTarget({
				targets: [
					{ provider: "a", model: "1", weight: 0.3 },
					{ provider: "b", model: "2", weight: 0.7 },
					{ provider: "c", model: "3", weight: 0.7 },
				],
			})?.provider,
		).toBe("b");
	});

	it("normalizeWeights splits evenly when all are zero", () => {
		expect(
			normalizeWeights([
				{ provider: "a", model: "1", weight: 0 },
				{ provider: "b", model: "2", weight: 0 },
			]).map((t) => t.weight),
		).toEqual([0.5, 0.5]);
	});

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

	it("validateAlias flags bad slugs, clashes and empty targets", () => {
		const rules = [rule()];
		expect(validateAlias({ ...emptyAlias(), slug: "a/b" }, rules).slug).toBeTruthy();
		expect(
			validateAlias({ ...emptyAlias(), slug: "free-chat", targets: [{ provider: "p", model: "m", weight: 1 }] }, rules).slug,
		).toBeTruthy();
		expect(
			validateAlias({ ...emptyAlias(), ruleId: "r1", slug: "free-chat", targets: [{ provider: "p", model: "m", weight: 1 }] }, rules),
		).toEqual({});
		expect(validateAlias({ ...emptyAlias(), slug: "ok" }, rules).targets).toBeTruthy();
		expect(
			validateAlias({ ...emptyAlias(), slug: "ok", targets: [{ provider: "p", model: "m", weight: 1 }], scope: "virtual_key" }, rules)
				.scope,
		).toBeTruthy();
	});
});