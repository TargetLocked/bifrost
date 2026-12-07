package server

// Fork-only plugins that are compiled in but are not upstream built-ins. They are enabled
// from config.json "plugins" or the API without a path, like a custom plugin, and reach
// loadBuiltinPlugin by name. Keeping them here leaves upstream's plugins.go with a single
// hook line, so a rebase rarely has to merge into it.

import (
	"context"
	"fmt"

	"github.com/maximhq/bifrost/core/schemas"
	configstoreTables "github.com/maximhq/bifrost/framework/configstore/tables"
	"github.com/maximhq/bifrost/plugins/routing"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/aliascatalog"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/opencodego"
)

// loadForkPlugin instantiates a fork plugin by name. ok is false when name is not one.
func loadForkPlugin(ctx context.Context, name string, pluginConfig any, bifrostConfig *lib.Config) (plugin schemas.BasePlugin, ok bool, err error) {
	switch name {
	case opencodego.PluginName:
		ocConfig, err := MarshalPluginConfig[opencodego.Config](pluginConfig)
		if err != nil {
			return nil, true, fmt.Errorf("failed to marshal %s plugin config: %w", opencodego.PluginName, err)
		}
		if ocConfig == nil {
			ocConfig = &opencodego.Config{}
		}
		keys := func(provider schemas.ModelProvider) []schemas.Key {
			k, _ := bifrostConfig.GetProviderKeysRaw(provider)
			return k
		}
		baseURL := func(provider schemas.ModelProvider) string {
			if p, err := bifrostConfig.GetProviderConfigRaw(provider); err == nil && p != nil && p.NetworkConfig != nil {
				return p.NetworkConfig.BaseURL
			}
			return ""
		}
		plugin, err := opencodego.Init(ctx, *ocConfig, logger, keys, baseURL)
		return plugin, true, err

	case aliascatalog.PluginName:
		acConfig, err := MarshalPluginConfig[aliascatalog.Config](pluginConfig)
		if err != nil {
			return nil, true, fmt.Errorf("failed to marshal %s plugin config: %w", aliascatalog.PluginName, err)
		}
		if acConfig == nil {
			acConfig = &aliascatalog.Config{}
		}
		// Looked up per listing: the routing plugin is replaced when its config is reloaded.
		rules := func(ctx context.Context) []*configstoreTables.TableRoutingRule {
			rp, err := lib.FindPluginAs[*routing.RoutingPlugin](bifrostConfig, routing.PluginName)
			if err != nil || rp == nil || rp.GetRuleStore() == nil {
				return nil
			}
			return rp.GetRuleStore().GetAllRules(ctx)
		}
		return aliascatalog.Init(*acConfig, rules), true, nil
	}
	return nil, false, nil
}
