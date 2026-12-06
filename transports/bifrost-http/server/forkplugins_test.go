package server

import (
	"testing"

	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/opencodego"
)

// TestForkPluginsLoadWithNullConfig pins that a fork plugin row saved without a config
// (POST /api/plugins with no "config", stored as null) loads with its defaults instead of
// failing with "invalid config type".
func TestForkPluginsLoadWithNullConfig(t *testing.T) {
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
