package aliascatalog

import (
	"context"
	"sort"
	"strings"
	"sync/atomic"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore/tables"
)

// PluginName is the name the plugin is configured under.
const PluginName = "alias-catalog"

// Config is the plugin's configuration.
type Config struct {
	// AliasesOnly drops every row from model listings except the aliases.
	// It changes what clients see listed, not what they may call.
	AliasesOnly bool `json:"aliases_only"`
}

// RulesFunc returns the routing rules currently in effect.
type RulesFunc func(ctx context.Context) []*tables.TableRoutingRule

// Plugin adds alias rows to model listings.
//
// Listings are built per provider, and each provider's page passes through
// PostLLMHook on its own: an alias row is added to the page of the provider of
// its primary target. Run it with placement "pre_builtin" so that its post-hook
// runs after every other plugin's and copies rows they have already filled in.
type Plugin struct {
	config atomic.Pointer[Config]
	rules  RulesFunc
}

// Init creates the plugin.
func Init(cfg Config, rules RulesFunc) *Plugin {
	p := &Plugin{rules: rules}
	p.config.Store(&cfg)
	return p
}

// UpdateConfig replaces the plugin's configuration.
func (p *Plugin) UpdateConfig(cfg Config) { p.config.Store(&cfg) }

func (p *Plugin) GetName() string { return PluginName }

func (p *Plugin) Cleanup() error { return nil }

func (p *Plugin) PreRequestHook(*schemas.BifrostContext, *schemas.BifrostRequest) error { return nil }

func (p *Plugin) PreLLMHook(_ *schemas.BifrostContext, req *schemas.BifrostRequest) (*schemas.BifrostRequest, *schemas.LLMPluginShortCircuit, error) {
	return req, nil, nil
}

func (p *Plugin) PostLLMHook(ctx *schemas.BifrostContext, resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) (*schemas.BifrostResponse, *schemas.BifrostError, error) {
	if resp == nil || resp.ListModelsResponse == nil || !fromHTTP(ctx) || p.rules == nil {
		return resp, bifrostErr, nil
	}
	aliases := visibleAliases(p.rules(ctx), virtualKeyID(ctx))
	process(p.config.Load(), resp.ListModelsResponse, aliases)
	return resp, bifrostErr, nil
}

// process adds the rows of the aliases whose primary target is on this page's
// provider and, with AliasesOnly, drops every other row.
func process(cfg *Config, lm *schemas.BifrostListModelsResponse, aliases map[string]*Alias) {
	provider := pageProvider(lm)
	var added []schemas.Model
	if provider != "" {
		for _, a := range sortedAliases(aliases) {
			primary := a.Primary()
			if primary.Provider != provider {
				continue
			}
			target := findRow(lm.Data, primary)
			// Without the target's row, add a bare row on the provider's last
			// page only, so a paged listing gets it once.
			if target == nil && lm.NextPageToken != "" {
				continue
			}
			added = append(added, aliasRow(a, target))
		}
	}
	if cfg != nil && cfg.AliasesOnly {
		lm.Data = added
		return
	}
	lm.Data = append(lm.Data, added...)
}

func findRow(rows []schemas.Model, t Target) *schemas.Model {
	id := t.String()
	for i := range rows {
		if rows[i].ID == id {
			return &rows[i]
		}
	}
	return nil
}

// pageProvider names the provider a listing page came from: the response's
// routing info when set, otherwise the prefix its rows share.
func pageProvider(lm *schemas.BifrostListModelsResponse) string {
	if p := lm.ExtraFields.RoutingInfo.Provider; p != "" {
		return string(p)
	}
	if p := lm.ExtraFields.Provider; p != "" {
		return string(p)
	}
	for _, row := range lm.Data {
		if i := strings.Index(row.ID, "/"); i > 0 {
			return row.ID[:i]
		}
	}
	return ""
}

func sortedAliases(m map[string]*Alias) []*Alias {
	out := make([]*Alias, 0, len(m))
	for _, a := range m {
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Slug < out[j].Slug })
	return out
}

// fromHTTP reports whether the listing was asked for over HTTP. Bifrost's own
// model discovery skips the plugin pipeline, so this only guards against other
// in-process callers relying on a complete list.
func fromHTTP(ctx *schemas.BifrostContext) bool {
	if ctx == nil {
		return false
	}
	_, ok := ctx.Value(schemas.BifrostContextKeyRequestHeaders).(map[string]string)
	return ok
}

func virtualKeyID(ctx *schemas.BifrostContext) string {
	grant := ctx.Grant()
	if grant == nil {
		return ""
	}
	identity := grant.Identity()
	if identity == nil {
		return ""
	}
	vk := identity.VirtualKey()
	if vk == nil {
		return ""
	}
	return vk.ID
}
