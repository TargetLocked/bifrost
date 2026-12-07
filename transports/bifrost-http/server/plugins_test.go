package server

import (
	"testing"

	"github.com/maximhq/bifrost/framework/logstore"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/aliascatalog"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/opencodego"
)

// TestLoggingPluginConfigTakesCaptureClientIPFromLogsStore pins that every load of the logging plugin, a reload from the
// stored plugin config included, follows logs_store.capture_client_ip rather than whatever the plugin config carries.
func TestLoggingPluginConfigTakesCaptureClientIPFromLogsStore(t *testing.T) {
	for _, capture := range []bool{true, false} {
		bifrostConfig := &lib.Config{LogsStoreConfig: &logstore.Config{CaptureClientIP: capture}}
		// A stored plugin config, as a PUT /api/plugins/logging reload decodes it: no capture_client_ip, or a stale one.
		for _, stored := range []map[string]any{{}, {"capture_client_ip": !capture}} {
			got, err := loggingPluginConfig(stored, bifrostConfig)
			if err != nil {
				t.Fatalf("loggingPluginConfig(%v): %v", stored, err)
			}
			if got.CaptureClientIP != capture {
				t.Errorf("logs_store capture=%t, stored %v: CaptureClientIP = %t, want %t", capture, stored, got.CaptureClientIP, capture)
			}
		}
	}
	got, err := loggingPluginConfig(map[string]any{"capture_client_ip": true}, &lib.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if got.CaptureClientIP {
		t.Error("without a logs_store config, capture stays off")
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
