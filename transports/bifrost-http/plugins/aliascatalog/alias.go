// Package aliascatalog lists model aliases in /v1/models.
//
// An alias is a routing rule of one fixed shape, which the web UI's alias panel
// writes and this package reads back:
//
//	name:           alias/<slug>
//	cel_expression: model == "<slug>" && provider == ""
//	targets:        one or more provider/model pairs
//	fallbacks:      optional provider/model chain
//
// The routing engine does the routing; this package only makes the slugs
// visible to clients that discover models through the list endpoint.
package aliascatalog

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore/tables"
)

// RulePrefix starts the name of every routing rule that is an alias.
const RulePrefix = "alias/"

const (
	scopeGlobal     = "global"
	scopeVirtualKey = "virtual_key"
)

// Target is one provider/model an alias routes to.
type Target struct {
	Provider string
	Model    string
	Weight   float64
}

func (t Target) String() string { return t.Provider + "/" + t.Model }

// Alias is a routing rule that has the alias shape.
type Alias struct {
	Slug        string
	RuleID      string
	Description string
	Scope       string
	ScopeID     string
	Priority    int
	Targets     []Target
	Fallbacks   []string
}

// Primary returns the target with the largest weight, the first one on a tie.
func (a *Alias) Primary() Target {
	best := a.Targets[0]
	for _, t := range a.Targets[1:] {
		if t.Weight > best.Weight {
			best = t
		}
	}
	return best
}

// celPattern matches `model == "<slug>" && provider == ""`, with any spacing.
// A single-quoted slug without escapes, which CEL also allows, is accepted too.
var celPattern = regexp.MustCompile(`^\s*model\s*==\s*("(?:[^"\\]|\\.)*"|'[^'\\]*')\s*&&\s*provider\s*==\s*(?:""|'')\s*$`)

func unquote(lit string) (string, error) {
	if strings.HasPrefix(lit, "'") {
		return lit[1 : len(lit)-1], nil
	}
	return strconv.Unquote(lit)
}

// AliasCEL returns the CEL expression for an alias slug.
func AliasCEL(slug string) string {
	return "model == " + strconv.Quote(slug) + ` && provider == ""`
}

// ParseRule returns the alias a routing rule describes, or false when the rule
// does not have the alias shape, is disabled, or has a scope the catalog does
// not list (only global and virtual-key scopes are listed).
func ParseRule(r *tables.TableRoutingRule) (*Alias, bool) {
	if r == nil || !r.EnabledValue() || !strings.HasPrefix(r.Name, RulePrefix) {
		return nil, false
	}
	m := celPattern.FindStringSubmatch(r.CelExpression)
	if m == nil {
		return nil, false
	}
	slug, err := unquote(m[1])
	if err != nil || slug == "" || slug != strings.TrimPrefix(r.Name, RulePrefix) {
		return nil, false
	}
	a := &Alias{
		Slug:        slug,
		RuleID:      r.ID,
		Description: r.Description,
		Scope:       r.Scope,
		Priority:    r.Priority,
	}
	if a.Scope == "" {
		a.Scope = scopeGlobal
	}
	if r.ScopeID != nil {
		a.ScopeID = *r.ScopeID
	}
	if a.Scope != scopeGlobal && a.Scope != scopeVirtualKey {
		return nil, false
	}
	for _, t := range r.Targets {
		if t.Provider == nil || t.Model == nil || *t.Provider == "" || *t.Model == "" {
			return nil, false
		}
		a.Targets = append(a.Targets, Target{Provider: *t.Provider, Model: *t.Model, Weight: t.Weight})
	}
	if len(a.Targets) == 0 {
		return nil, false
	}
	for _, f := range r.ParsedFallbacks {
		if f.Provider != "" && f.Model != "" {
			a.Fallbacks = append(a.Fallbacks, string(f.Provider)+"/"+f.Model)
		}
	}
	return a, true
}

// visibleAliases returns, per slug, the alias a caller with virtual key vkID
// sees: a rule scoped to that virtual key wins over a global one, and within a
// scope the rule with the lowest priority number wins, as in the routing engine.
func visibleAliases(rules []*tables.TableRoutingRule, vkID string) map[string]*Alias {
	out := make(map[string]*Alias)
	for _, r := range rules {
		a, ok := ParseRule(r)
		if !ok {
			continue
		}
		if a.Scope == scopeVirtualKey && (vkID == "" || a.ScopeID != vkID) {
			continue
		}
		cur, seen := out[a.Slug]
		if !seen || outranks(a, cur) {
			out[a.Slug] = a
		}
	}
	return out
}

func outranks(a, b *Alias) bool {
	if (a.Scope == scopeVirtualKey) != (b.Scope == scopeVirtualKey) {
		return a.Scope == scopeVirtualKey
	}
	return a.Priority < b.Priority
}

// aliasRow builds the list row for an alias. When the primary target's own row
// is known its metadata is copied, so clients see the limits and pricing of the
// model the alias normally reaches.
func aliasRow(a *Alias, target *schemas.Model) schemas.Model {
	var row schemas.Model
	if target != nil {
		row = *target
		row.SupportedParameters = append([]string(nil), target.SupportedParameters...)
		row.SupportedMethods = append([]string(nil), target.SupportedMethods...)
	}
	row.ID = a.Slug
	row.Alias = nil
	row.CanonicalSlug = nil
	row.NormalizedName = nil
	row.HuggingFaceID = nil
	row.OwnedBy = schemas.Ptr("bifrost-alias")
	// Clients show the name in model pickers, so it names the alias, not its target.
	row.Name = schemas.Ptr(a.Slug)
	if a.Description != "" {
		row.Description = schemas.Ptr(a.Description)
	}
	attrs := make(map[string]string, len(row.AdditionalAttributes)+3)
	if target != nil {
		for k, v := range target.AdditionalAttributes {
			attrs[k] = v
		}
	}
	targets := make([]string, len(a.Targets))
	for i, t := range a.Targets {
		targets[i] = t.String()
	}
	attrs["alias_primary"] = a.Primary().String()
	attrs["alias_targets"] = strings.Join(targets, ",")
	if len(a.Fallbacks) > 0 {
		attrs["alias_fallbacks"] = strings.Join(a.Fallbacks, ",")
	} else {
		delete(attrs, "alias_fallbacks")
	}
	row.AdditionalAttributes = attrs
	return row
}
