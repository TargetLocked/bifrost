package aliascatalog

import (
	"context"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore/tables"
)

func rule(name, cel string, targets ...string) *tables.TableRoutingRule {
	r := &tables.TableRoutingRule{ID: "id-" + name, Name: name, CelExpression: cel, Scope: "global"}
	for i := 0; i+1 < len(targets); i += 2 {
		r.Targets = append(r.Targets, tables.TableRoutingTarget{
			Provider: schemas.Ptr(targets[i]), Model: schemas.Ptr(targets[i+1]), Weight: 1,
		})
	}
	return r
}

func TestAliasCELRoundTrip(t *testing.T) {
	for _, slug := range []string{"free-chat", `we"ird\slug`, "a/b"} {
		r := rule(RulePrefix+slug, AliasCEL(slug), "openrouter", "m")
		a, ok := ParseRule(r)
		if !ok || a.Slug != slug {
			t.Fatalf("slug %q: got %+v, %v", slug, a, ok)
		}
	}
}

func TestParseRuleRejectsOtherShapes(t *testing.T) {
	disabled := rule("alias/x", AliasCEL("x"), "p", "m")
	disabled.Enabled = schemas.Ptr(false)
	team := rule("alias/x", AliasCEL("x"), "p", "m")
	team.Scope = "team"
	noModel := rule("alias/x", AliasCEL("x"), "p", "m")
	noModel.Targets[0].Model = nil
	cases := map[string]*tables.TableRoutingRule{
		"no prefix":        rule("x", AliasCEL("x"), "p", "m"),
		"name mismatch":    rule("alias/y", AliasCEL("x"), "p", "m"),
		"no provider cond": rule("alias/x", `model == "x"`, "p", "m"),
		"extra condition":  rule("alias/x", `model == "x" && provider == "" && headers["a"] == "b"`, "p", "m"),
		"no targets":       rule("alias/x", AliasCEL("x")),
		"disabled":         disabled,
		"team scope":       team,
		"target no model":  noModel,
	}
	for name, r := range cases {
		if a, ok := ParseRule(r); ok {
			t.Errorf("%s: parsed as %+v", name, a)
		}
	}
	for _, cel := range []string{`  model=="x"&&provider==""  `, `model == 'x' && provider == ''`} {
		if _, ok := ParseRule(rule("alias/x", cel, "p", "m")); !ok {
			t.Errorf("variant %s not accepted", cel)
		}
	}
}

func TestPrimaryIsHeaviestTarget(t *testing.T) {
	a := &Alias{Targets: []Target{{"a", "1", 0.3}, {"b", "2", 0.7}, {"c", "3", 0.7}}}
	if got := a.Primary().String(); got != "b/2" {
		t.Fatalf("primary %s", got)
	}
}

func TestVisibleAliasesPrefersVirtualKeyScope(t *testing.T) {
	global := rule("alias/x", AliasCEL("x"), "p", "global-model")
	scoped := rule("alias/x", AliasCEL("x"), "p", "vk-model")
	scoped.Scope, scoped.ScopeID = "virtual_key", schemas.Ptr("vk1")
	other := rule("alias/y", AliasCEL("y"), "p", "m")
	other.Scope, other.ScopeID = "virtual_key", schemas.Ptr("vk2")
	rules := []*tables.TableRoutingRule{global, scoped, other}

	if got := visibleAliases(rules, "vk1"); got["x"].Primary().Model != "vk-model" || got["y"] != nil {
		t.Fatalf("vk1 sees %+v", got)
	}
	if got := visibleAliases(rules, ""); got["x"].Primary().Model != "global-model" || len(got) != 1 {
		t.Fatalf("no vk sees %+v", got)
	}
}

func listPage(provider string, ids ...string) *schemas.BifrostListModelsResponse {
	lm := &schemas.BifrostListModelsResponse{}
	lm.ExtraFields.Provider = schemas.ModelProvider(provider)
	for _, id := range ids {
		lm.Data = append(lm.Data, schemas.Model{
			ID: id, Name: schemas.Ptr("Name of " + id), ContextLength: schemas.Ptr(1000),
			Alias: schemas.Ptr("upstream"), AdditionalAttributes: map[string]string{"family": "f"},
		})
	}
	return lm
}

func TestProcessAddsAliasRowFromTarget(t *testing.T) {
	a, _ := ParseRule(rule("alias/free-chat", AliasCEL("free-chat"), "openrouter", "gemma", "opencode-go", "subq"))
	a.Fallbacks = []string{"opencode-go/haiku"}
	aliases := map[string]*Alias{"free-chat": a}

	lm := listPage("openrouter", "openrouter/gemma", "openrouter/other")
	process(&Config{}, lm, aliases)
	if len(lm.Data) != 3 {
		t.Fatalf("rows %d", len(lm.Data))
	}
	row := lm.Data[2]
	if row.ID != "free-chat" || *row.Name != "free-chat" || *row.ContextLength != 1000 || row.Alias != nil {
		t.Fatalf("row %+v", row)
	}
	if row.AdditionalAttributes["alias_primary"] != "openrouter/gemma" ||
		row.AdditionalAttributes["alias_targets"] != "openrouter/gemma,opencode-go/subq" ||
		row.AdditionalAttributes["alias_fallbacks"] != "opencode-go/haiku" ||
		row.AdditionalAttributes["family"] != "f" {
		t.Fatalf("attrs %v", row.AdditionalAttributes)
	}
	if _, leaked := lm.Data[0].AdditionalAttributes["alias_primary"]; leaked {
		t.Fatal("target row was modified")
	}

	// The other provider's page gets no row for it.
	other := listPage("opencode-go", "opencode-go/subq")
	process(&Config{}, other, aliases)
	if len(other.Data) != 1 {
		t.Fatalf("other provider rows %d", len(other.Data))
	}
}

func TestProcessBareRowOnlyOnLastPage(t *testing.T) {
	a, _ := ParseRule(rule("alias/x", AliasCEL("x"), "openrouter", "missing"))
	aliases := map[string]*Alias{"x": a}

	page := listPage("openrouter", "openrouter/a")
	page.NextPageToken = "next"
	process(&Config{}, page, aliases)
	if len(page.Data) != 1 {
		t.Fatalf("non-last page rows %d", len(page.Data))
	}
	last := listPage("openrouter", "openrouter/b")
	process(&Config{}, last, aliases)
	if len(last.Data) != 2 || last.Data[1].ID != "x" || *last.Data[1].Name != "x" {
		t.Fatalf("last page %+v", last.Data)
	}
}

func TestProcessAliasesOnly(t *testing.T) {
	a, _ := ParseRule(rule("alias/x", AliasCEL("x"), "openrouter", "a"))
	aliases := map[string]*Alias{"x": a}
	lm := listPage("openrouter", "openrouter/a", "openrouter/b")
	process(&Config{AliasesOnly: true}, lm, aliases)
	if len(lm.Data) != 1 || lm.Data[0].ID != "x" {
		t.Fatalf("rows %+v", lm.Data)
	}
	empty := listPage("anthropic", "anthropic/c")
	process(&Config{AliasesOnly: true}, empty, aliases)
	if len(empty.Data) != 0 {
		t.Fatalf("rows %+v", empty.Data)
	}
}

func TestPageProviderFromRows(t *testing.T) {
	lm := &schemas.BifrostListModelsResponse{Data: []schemas.Model{{ID: "openrouter/a"}}}
	if got := pageProvider(lm); got != "openrouter" {
		t.Fatalf("provider %q", got)
	}
}

func TestPostLLMHookOnlyForHTTP(t *testing.T) {
	rules := []*tables.TableRoutingRule{rule("alias/x", AliasCEL("x"), "openrouter", "a")}
	p := Init(Config{AliasesOnly: true}, func(context.Context) []*tables.TableRoutingRule { return rules })

	internal := schemas.NewBifrostContext(context.Background(), schemas.NoDeadline)
	resp := &schemas.BifrostResponse{ListModelsResponse: listPage("openrouter", "openrouter/a", "openrouter/b")}
	p.PostLLMHook(internal, resp, nil)
	if len(resp.ListModelsResponse.Data) != 2 {
		t.Fatalf("internal listing changed: %+v", resp.ListModelsResponse.Data)
	}

	httpCtx := schemas.NewBifrostContext(context.Background(), schemas.NoDeadline)
	httpCtx.SetValue(schemas.BifrostContextKeyRequestHeaders, map[string]string{})
	resp = &schemas.BifrostResponse{ListModelsResponse: listPage("openrouter", "openrouter/a", "openrouter/b")}
	p.PostLLMHook(httpCtx, resp, nil)
	if len(resp.ListModelsResponse.Data) != 1 || resp.ListModelsResponse.Data[0].ID != "x" {
		t.Fatalf("http listing %+v", resp.ListModelsResponse.Data)
	}
}
