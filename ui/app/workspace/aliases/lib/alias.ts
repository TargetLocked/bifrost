/**
 * Aliases are routing rules of one fixed shape (fork-only feature):
 *
 *   name:           alias/<slug>
 *   cel_expression: model == "<slug>" && provider == ""
 *   targets:        provider/model pairs with weights
 *   fallbacks:      ordered provider/model chain
 *
 * The alias-catalog plugin reads the same shape to list the slugs in /v1/models,
 * so these helpers and plugins/aliascatalog/alias.go must agree.
 */

import type { CreateRoutingRuleRequest, RoutingFallbackWire, RoutingRule } from "@/lib/types/routingRules";

export const ALIAS_RULE_PREFIX = "alias/";
export const ALIAS_CATALOG_PLUGIN = "alias-catalog";
/** New aliases take the first free priority from here, after hand-written rules. */
export const ALIAS_PRIORITY_BASE = 1000;

/** Slugs are bare model names: no "/", so they never parse as provider/model. */
export const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]*$/;

export type AliasScope = "global" | "virtual_key";

export interface AliasTarget {
	provider: string;
	model: string;
	weight: number;
}

export interface AliasFallback {
	provider: string;
	model: string;
}

export interface Alias {
	ruleId?: string;
	slug: string;
	description: string;
	targets: AliasTarget[];
	fallbacks: AliasFallback[];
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

function fallbackParts(fb: RoutingFallbackWire): AliasFallback | null {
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
	if (!rule.targets?.length) return null;
	const targets: AliasTarget[] = [];
	for (const t of rule.targets) {
		if (!t.provider || !t.model || t.key_id) return null;
		targets.push({ provider: t.provider, model: t.model, weight: t.weight });
	}
	const fallbacks: AliasFallback[] = [];
	for (const fb of rule.fallbacks ?? []) {
		const parts = fallbackParts(fb);
		if (!parts) return null;
		fallbacks.push(parts);
	}
	return {
		ruleId: rule.id,
		slug,
		description: rule.description ?? "",
		targets,
		fallbacks,
		scope: rule.scope,
		scopeId: rule.scope === "virtual_key" ? (rule.scope_id ?? "") : "",
		enabled: rule.enabled,
		priority: rule.priority,
	};
}

/** The target listed for the alias in /v1/models: the heaviest, the first on a tie. */
export function primaryTarget(alias: Pick<Alias, "targets">): AliasTarget | undefined {
	let best: AliasTarget | undefined;
	for (const t of alias.targets) {
		if (!best || t.weight > best.weight) best = t;
	}
	return best;
}

/** Spreads weights so they sum to 1, as the routing API requires. Even split when all are 0. */
export function normalizeWeights(targets: AliasTarget[]): AliasTarget[] {
	const total = targets.reduce((sum, t) => sum + (Number.isFinite(t.weight) && t.weight > 0 ? t.weight : 0), 0);
	if (total <= 0) return targets.map((t) => ({ ...t, weight: 1 / targets.length }));
	return targets.map((t) => ({ ...t, weight: (Number.isFinite(t.weight) && t.weight > 0 ? t.weight : 0) / total }));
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
	targets?: string;
	fallbacks?: string;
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
	if (alias.targets.length === 0) errors.targets = "Add at least one target.";
	else if (alias.targets.some((t) => !t.provider || !t.model)) errors.targets = "Every target needs a provider and a model.";
	else if (alias.targets.every((t) => !(t.weight > 0))) errors.targets = "At least one target needs a weight above 0.";
	if (alias.fallbacks.some((f) => !f.provider || !f.model)) errors.fallbacks = "Every fallback needs a provider and a model.";
	if (alias.scope === "virtual_key" && !alias.scopeId) errors.scope = "Pick a virtual key.";
	return errors;
}

export function aliasToRuleRequest(alias: Alias, priority: number): CreateRoutingRuleRequest {
	return {
		name: ALIAS_RULE_PREFIX + alias.slug,
		description: alias.description,
		cel_expression: aliasCEL(alias.slug),
		targets: normalizeWeights(alias.targets).map((t) => ({ provider: t.provider, model: t.model, weight: t.weight })),
		fallbacks: alias.fallbacks.map((f) => `${f.provider}/${f.model}`),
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
		targets: [{ provider: "", model: "", weight: 1 }],
		fallbacks: [],
		scope: "global",
		scopeId: "",
		enabled: true,
	};
}