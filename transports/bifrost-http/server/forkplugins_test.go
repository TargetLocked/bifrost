package server

import (
	"testing"

	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/aliascatalog"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/opencodego"
)

// TestForkPluginsLoadThroughBuiltinLoader pins the hook in loadBuiltinPlugin: fork plugins
// reach their loader by name, and an unknown name still fails as before.
func TestForkPluginsLoadThroughBuiltinLoader(t *testing.T) {
	p, err := loadBuiltinPlugin(t.Context(), aliascatalog.PluginName, map[string]any{"aliases_only": true}, &lib.Config{})
	if err != nil || p == nil || p.GetName() != aliascatalog.PluginName {
		t.Fatalf("alias-catalog: plugin=%v err=%v", p, err)
	}
	if _, err := loadBuiltinPlugin(t.Context(), "no-such-plugin", nil, &lib.Config{}); err == nil {
		t.Fatal("an unknown plugin name should still be refused")
	}
}

// TestForkPluginsLoadWithNullConfig pins that a fork plugin row saved without a config
// (POST /api/plugins with no "config", stored as null) loads with its defaults instead of
// failing with "invalid config type".
func TestForkPluginsLoadWithNullConfig(t *testing.T) {
	p, err := loadBuiltinPlugin(t.Context(), aliascatalog.PluginName, nil, &lib.Config{})
	if err != nil {
		t.Fatalf("alias-catalog with null config: %v", err)
	}
	if p == nil || p.GetName() != aliascatalog.PluginName {
		t.Fatalf("got plugin %v", p)
	}

	cfg, err := forkPluginConfig[opencodego.Config](nil)
	if err != nil || cfg == nil {
		t.Fatalf("opencode-go-router null config: cfg=%v err=%v", cfg, err)
	}
	cfg, err = forkPluginConfig[opencodego.Config](map[string]any{"refresh_interval_seconds": 60})
	if err != nil || cfg.RefreshIntervalSeconds != 60 {
		t.Fatalf("map config: cfg=%+v err=%v", cfg, err)
	}
	if _, err := forkPluginConfig[opencodego.Config](42); err == nil {
		t.Fatal("a config that is not an object should still be refused")
	}
}
