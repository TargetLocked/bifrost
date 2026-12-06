package opencodego

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

// enrichModel fills a list-models row with the OpenCode Go model's metadata.
// Values from OpenCode overwrite what the row has: the built-in provider keeps
// only id, created and owned_by from the upstream list, and the datasheet
// backfill that runs later only fills fields still empty.
func enrichModel(row *schemas.Model, m *ocModel) {
	if row == nil || m == nil {
		return
	}
	if m.Name != "" {
		row.Name = schemas.Ptr(m.Name)
	}
	if m.Description != "" {
		row.Description = schemas.Ptr(m.Description)
	}
	if m.CanonicalID != "" {
		row.CanonicalSlug = schemas.Ptr(m.CanonicalID)
	}
	if m.Created != nil && row.Created == nil {
		row.Created = m.Created
	}
	if m.OwnedBy != "" && row.OwnedBy == nil {
		row.OwnedBy = schemas.Ptr(m.OwnedBy)
	}

	if m.Limit.Context > 0 {
		row.ContextLength = schemas.Ptr(m.Limit.Context)
		input := m.Limit.Context
		if m.Limit.Input > 0 {
			input = m.Limit.Input
		}
		row.MaxInputTokens = schemas.Ptr(input)
	}
	if m.Limit.Output > 0 {
		row.MaxOutputTokens = schemas.Ptr(m.Limit.Output)
	}
	if m.Limit.Context > 0 || m.Limit.Output > 0 {
		top := &schemas.TopProvider{}
		if m.Limit.Context > 0 {
			top.ContextLength = schemas.Ptr(m.Limit.Context)
		}
		if m.Limit.Output > 0 {
			top.MaxCompletionTokens = schemas.Ptr(m.Limit.Output)
		}
		row.TopProvider = top
	}

	if in, out := modalities(m.Modalities.Input), modalities(m.Modalities.Output); len(in) > 0 || len(out) > 0 {
		arch := &schemas.Architecture{InputModalities: in, OutputModalities: out}
		if len(in) > 0 && len(out) > 0 {
			arch.Modality = schemas.Ptr(strings.Join(in, "+") + "->" + strings.Join(out, "+"))
		}
		row.Architecture = arch
	}

	if pricing := pricingOf(m); pricing != nil {
		row.Pricing = pricing
	}

	if r := m.Capabilities.Reasoning; r != nil && r.Supported {
		row.Reasoning = &schemas.ModelReasoning{SupportedEfforts: slices.Clone(r.Effort)}
	}
	if params := supportedParameters(m); len(params) > 0 {
		row.SupportedParameters = params
	}
	if apis := apiNames(m); len(apis) > 0 {
		row.SupportedMethods = apis
	}

	attrs := make(map[string]string, len(row.AdditionalAttributes)+8)
	for k, v := range row.AdditionalAttributes {
		attrs[k] = v
	}
	setAttr := func(k, v string) {
		if v != "" {
			attrs[k] = v
		}
	}
	setAttr("opencode_type", m.Type)
	setAttr("opencode_recommended_api", m.RecommendedAPI)
	setAttr("opencode_routed_api", m.route().String())
	setAttr("family", m.Family)
	setAttr("knowledge_cutoff", m.Knowledge)
	setAttr("release_date", m.ReleaseDate)
	if m.OpenWeights != nil {
		attrs["open_weights"] = strconv.FormatBool(*m.OpenWeights)
	}
	if m.conditionalPricing() {
		attrs["pricing_note"] = "base rates shown; OpenCode applies time-of-day or long-context multipliers to this model"
	}
	if len(attrs) > 0 {
		row.AdditionalAttributes = attrs
	}
}

// modalities reduces OpenCode's MIME-style modality list ("image/png",
// "application/pdf", ...) to the coarse names other providers report.
func modalities(in []string) []string {
	var out []string
	add := func(s string) {
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	for _, v := range in {
		v = strings.ToLower(strings.TrimSpace(v))
		switch {
		case v == "":
		case strings.HasPrefix(v, "image"):
			add("image")
		case strings.HasPrefix(v, "audio"):
			add("audio")
		case strings.HasPrefix(v, "video"):
			add("video")
		case strings.HasPrefix(v, "application/"), v == "pdf", v == "file":
			add("file")
		case strings.HasPrefix(v, "text"):
			add("text")
		default:
			add(v)
		}
	}
	return out
}

// pricingOf converts OpenCode's USD-per-million-token text prices into the
// per-token decimal strings Bifrost's list rows use.
func pricingOf(m *ocModel) *schemas.Pricing {
	t := m.Cost.Text
	if t == nil {
		return nil
	}
	p := &schemas.Pricing{}
	set := false
	if t.Input != nil {
		if t.Input.Price != nil {
			p.Prompt = perToken(t.Input.Price.value)
			set = true
		}
		if c := t.Input.Cache; c != nil {
			if c.Read != nil {
				p.InputCacheRead = perToken(c.Read.value)
				set = true
			}
			if c.Write != nil {
				p.InputCacheWrite = perToken(c.Write.value)
				set = true
			}
		}
	}
	if t.Output != nil && t.Output.Price != nil {
		p.Completion = perToken(t.Output.Price.value)
		set = true
	}
	if !set {
		return nil
	}
	return p
}

func perToken(perMillion float64) *string {
	return schemas.Ptr(fmt.Sprintf("%.10f", perMillion/1e6))
}

func supportedParameters(m *ocModel) []string {
	if m.Type != "" && m.Type != "chat" {
		return nil
	}
	params := []string{"max_tokens"}
	c := m.Capabilities
	if c.Tools != nil && c.Tools.Supported {
		params = append(params, "tools", "tool_choice")
	}
	if c.Reasoning != nil && c.Reasoning.Supported {
		params = append(params, "reasoning")
	}
	if c.StructuredOutput {
		params = append(params, "response_format", "structured_outputs")
	}
	if c.Temperature {
		params = append(params, "temperature")
	}
	if c.TopP {
		params = append(params, "top_p")
	}
	if c.TopK {
		params = append(params, "top_k")
	}
	return params
}

// apiNames lists the upstream APIs the model is served on, recommended first.
func apiNames(m *ocModel) []string {
	names := make([]string, 0, len(m.API))
	if _, ok := m.API[m.RecommendedAPI]; ok {
		names = append(names, m.RecommendedAPI)
	}
	rest := make([]string, 0, len(m.API))
	for k := range m.API {
		if k != m.RecommendedAPI {
			rest = append(rest, k)
		}
	}
	slices.Sort(rest)
	return append(names, rest...)
}
