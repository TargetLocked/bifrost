package server

import (
	"testing"

	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/plugins/aliascatalog"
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
