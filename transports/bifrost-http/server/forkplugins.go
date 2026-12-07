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
		ocConfig, err := forkPluginConfig[opencodego.Config](pluginConfig)
		if err != nil {
			return nil, true, fmt.Errorf("failed to marshal %s plugin config: %w", opencodego.PluginName, err)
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
		acConfig, err := forkPluginConfig[aliascatalog.Config](pluginConfig)
		if err != nil {
			return nil, true, fmt.Errorf("failed to marshal %s plugin config: %w", aliascatalog.PluginName, err)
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

// forkPluginConfig decodes the config of a fork plugin, whose defaults all live in the
// zero Config. Unlike the built-ins, which startup builds from client config, these load
// from their stored row, and a row created without a config is stored as JSON null and
// read back as a nil interface, which MarshalPluginConfig refuses.
func forkPluginConfig[T any](pluginConfig any) (*T, error) {
	if pluginConfig == nil {
		return new(T), nil
	}
	config, err := MarshalPluginConfig[T](pluginConfig)
	if err != nil {
		return nil, err
	}
	if config == nil {
		config = new(T)
	}
	return config, nil
}
