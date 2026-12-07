/**
 * Aliases are routing rules of one fixed shape (fork-only feature):
 *
 *   name:           alias/<slug>
 *   cel_expression: model == "<slug>" && provider == ""
 *   targets:        one provider/model, the first of the alias's models
 *   fallbacks:      the alias's other models, in order
 *
 * The alias-catalog plugin reads the same shape to list the slugs in /v1/models,
 * so these helpers and plugins/aliascatalog/alias.go must agree. The plugin also
 * lists rules that split traffic over several targets; the panel leaves those to
 * the Routing Rules page, because an ordered list cannot hold their weights.
 */

import type { CreateRoutingRuleRequest, RoutingFallbackWire, RoutingRule } from "@/lib/types/routingRules";

export const ALIAS_RULE_PREFIX = "alias/";
export const ALIAS_CATALOG_PLUGIN = "alias-catalog";
/** New aliases take the first free priority from here, after hand-written rules. */
export const ALIAS_PRIORITY_BASE = 1000;

/** Slugs are bare model names: no "/", so they never parse as provider/model. */
export const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]*$/;

export type AliasScope = "global" | "virtual_key";

export interface AliasModel {
	provider: string;
	model: string;
}

export interface Alias {
	ruleId?: string;
	slug: string;
	description: string;
	/** Tried in order; the first one is listed in /v1/models. */
	models: AliasModel[];
	/** First-token deadline set on the Routing Rules page. Not editable here, but kept on save. */
	ttftTimeoutMs?: number;
	scope: AliasScope;
	scopeId: string;
	enabled: boolean;
	priority?: number;
}

export function aliasCEL(slug: string): string {
	return `model == ${JSON.stringify(slug)} && provider == ""`;
}

const CEL_PATTERN = /^\s*model\s*==\s*("(?:[^"\\]|\\.)*"|'[^'\\]*')\s*&&\s*provider\s*==\s*(?:""|'')\s*$/;

function unquote(literal: string): string | null {
	if (literal.startsWith("'")) return literal.slice(1, -1);
	try {
		const value = JSON.parse(literal);
		return typeof value === "string" ? value : null;
	} catch {
		return null;
	}
}

/** True when a rule is named like an alias, whether or not it still has the alias shape. */
export function isAliasNamed(rule: Pick<RoutingRule, "name">): boolean {
	return rule.name.startsWith(ALIAS_RULE_PREFIX);
}

function fallbackParts(fb: RoutingFallbackWire): AliasModel | null {
	if (typeof fb === "string") {
		const i = fb.indexOf("/");
		if (i <= 0 || i === fb.length - 1) return null;
		return { provider: fb.slice(0, i), model: fb.slice(i + 1) };
	}
	// A key-pinned fallback is something the panel cannot edit without losing the pin.
	if (fb.key_id) return null;
	if (!fb.provider || !fb.model) return null;
	return { provider: fb.provider, model: fb.model };
}

/**
 * Returns the alias a rule describes, or null when the rule does not have the
 * alias shape. Disabled rules are still aliases: the panel shows and toggles them.
 */
export function ruleToAlias(rule: RoutingRule): Alias | null {
	if (!isAliasNamed(rule)) return null;
	const match = CEL_PATTERN.exec(rule.cel_expression ?? "");
	if (!match) return null;
	const slug = unquote(match[1]);
	if (!slug || slug !== rule.name.slice(ALIAS_RULE_PREFIX.length)) return null;
	if (rule.scope !== "global" && rule.scope !== "virtual_key") return null;
	if (rule.chain_rule) return null;
	// Several targets split traffic by weight, which an ordered list cannot hold.
	if (rule.targets?.length !== 1) return null;
	const [target] = rule.targets;
	if (!target.provider || !target.model || target.key_id) return null;
	const models: AliasModel[] = [{ provider: target.provider, model: target.model }];
	for (const fb of rule.fallbacks ?? []) {
		const parts = fallbackParts(fb);
		if (!parts) return null;
		models.push(parts);
	}
	return {
		ruleId: rule.id,
		slug,
		description: rule.description ?? "",
		models,
		...(target.ttft_timeout_ms ? { ttftTimeoutMs: target.ttft_timeout_ms } : {}),
		scope: rule.scope,
		scopeId: rule.scope === "virtual_key" ? (rule.scope_id ?? "") : "",
		enabled: rule.enabled,
		priority: rule.priority,
	};
}

/** First priority at or above ALIAS_PRIORITY_BASE that no other rule in the scope uses. */
export function nextFreePriority(rules: RoutingRule[], scope: AliasScope, scopeId: string, ignoreRuleId?: string): number {
	const taken = new Set(
		rules
			.filter((r) => r.id !== ignoreRuleId && r.scope === scope && (scope === "global" || (r.scope_id ?? "") === scopeId))
			.map((r) => r.priority),
	);
	let p = ALIAS_PRIORITY_BASE;
	while (taken.has(p)) p++;
	return p;
}

export interface AliasValidation {
	slug?: string;
	models?: string;
	scope?: string;
}

export function validateAlias(alias: Alias, rules: RoutingRule[]): AliasValidation {
	const errors: AliasValidation = {};
	if (!SLUG_PATTERN.test(alias.slug)) {
		errors.slug = 'Use letters, digits and . _ : @ - only, starting with a letter or digit. No "/".';
	} else {
		const clash = rules.find(
			(r) =>
				r.id !== alias.ruleId &&
				r.name === ALIAS_RULE_PREFIX + alias.slug &&
				r.scope === alias.scope &&
				(alias.scope === "global" || (r.scope_id ?? "") === alias.scopeId),
		);
		if (clash) errors.slug = "An alias with this slug already exists in this scope.";
	}
	if (alias.models.length === 0) errors.models = "Add at least one model.";
	else if (alias.models.some((m) => !m.provider || !m.model)) errors.models = "Every row needs a provider and a model.";
	if (alias.scope === "virtual_key" && !alias.scopeId) errors.scope = "Pick a virtual key.";
	return errors;
}

/** Moves one item, keeping the others in order. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
	const next = [...items];
	next.splice(to, 0, ...next.splice(from, 1));
	return next;
}

/**
 * The provider order the aliases already follow: where they disagree, the order
 * most of them use. Aliases that all follow one order give back an order that
 * changes none of them.
 */
export function commonProviderOrder(aliases: Pick<Alias, "models">[]): string[] {
	const lists = aliases.map((a) => [...new Set(a.models.map((m) => m.provider))]);
	const remaining = [...new Set(lists.flat())];
	// lead(a, b) > 0 when more aliases put a before b than b before a.
	const lead = (a: string, b: string) =>
		lists.reduce((n, l) => (l.includes(a) && l.includes(b) ? n + (l.indexOf(a) < l.indexOf(b) ? 1 : -1) : n), 0);
	const order: string[] = [];
	while (remaining.length > 0) {
		const losses = remaining.map((p) => remaining.filter((q) => q !== p && lead(q, p) > 0).length);
		order.push(...remaining.splice(losses.indexOf(Math.min(...losses)), 1));
	}
	return order;
}

/** The aliases whose models change place when sorted by provider, already sorted. */
export function reorderAliases(aliases: Alias[], order: string[]): Alias[] {
	const rank = (m: AliasModel) => {
		const i = order.indexOf(m.provider);
		return i < 0 ? order.length : i;
	};
	return aliases
		.map((alias) => ({ alias, models: [...alias.models].sort((a, b) => rank(a) - rank(b)) }))
		.filter(({ alias, models }) => models.some((m, i) => m !== alias.models[i]))
		.map(({ alias, models }) => ({ ...alias, models }));
}

/** The rule fields that hold an alias's model list. */
export function modelsToRuleFields(
	alias: Pick<Alias, "models" | "ttftTimeoutMs">,
): Pick<CreateRoutingRuleRequest, "targets" | "fallbacks"> {
	const [first, ...rest] = alias.models;
	return {
		targets: [
			{
				provider: first.provider,
				model: first.model,
				weight: 1,
				...(alias.ttftTimeoutMs ? { ttft_timeout_ms: alias.ttftTimeoutMs } : {}),
			},
		],
		fallbacks: rest.map((m) => `${m.provider}/${m.model}`),
	};
}

export function aliasToRuleRequest(alias: Alias, priority: number): CreateRoutingRuleRequest {
	return {
		name: ALIAS_RULE_PREFIX + alias.slug,
		description: alias.description,
		cel_expression: aliasCEL(alias.slug),
		...modelsToRuleFields(alias),
		scope: alias.scope,
		...(alias.scope === "virtual_key" ? { scope_id: alias.scopeId } : {}),
		priority,
		enabled: alias.enabled,
		chain_rule: false,
	};
}

export function emptyAlias(): Alias {
	return {
		slug: "",
		description: "",
		models: [{ provider: "", model: "" }],
		scope: "global",
		scopeId: "",
		enabled: true,
	};
}