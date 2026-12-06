package opencodego

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

const fixture = `{"object":"list","data":[
 {"id":"chat-model","name":"Chat Model","type":"chat","recommended_api":"chat-completions",
  "api":{"chat-completions":{"base_url":"https://opencode.ai/inference/go/openai/v1"}},"limit":{"context":1000,"output":100},
  "cost":{"text":{"input":{"price":0.15,"cache":{"read":0.003}},"output":{"price":0.6}},"multipliers":[{"factor":2}]},
  "modalities":{"input":["text","image/png","image/jpeg","application/pdf"],"output":["text"]},
  "capabilities":{"tools":{"supported":true},"reasoning":{"supported":true,"effort":["low","high"]},"temperature":true}},
 {"id":"resp-model","name":"Responses Model","type":"chat","recommended_api":"responses","api":{"responses":{"base_url":"https://opencode.ai/inference/go/openai/v1"}},
  "limit":{"context":4000,"output":4000},"cost":{"text":{"input":{"price":0},"output":{"price":0}}}},
 {"id":"msg-model","type":"chat","recommended_api":"messages","api":{"messages":{"base_url":"https://opencode.ai/inference/go/anthropic/v1/"}},
  "cost":{"text":{"input":{"price":1.5,"cache":{"read":0.075,"write":{"1h":3,"5m":1.875}}},"output":{"price":4.5}}}},
 {"id":"broken-model","limit":"not-an-object"},
 {"id":"gem-model","type":"chat","recommended_api":"interactions","api":{"generate-content":{"base_url":"https://opencode.ai/inference/go/google/v1beta"},"interactions":{"base_url":"https://opencode.ai/inference/go/google/v1beta"}}},
 {"id":"emb-model","type":"embedding","recommended_api":"embeddings","api":{"embeddings":{}}}
]}`

func testIndex(t *testing.T) *modelIndex {
	t.Helper()
	ix, err := parseIndex([]byte(fixture))
	if err != nil {
		t.Fatal(err)
	}
	return ix
}

func testKeys(provider schemas.ModelProvider) []schemas.Key {
	if provider != "opencode-go" {
		return nil
	}
	return []schemas.Key{{Aliases: schemas.KeyAliases{"free": {ModelID: "resp-model"}, "smart": {ModelID: "msg-model"}}}}
}

func newTestPlugin(t *testing.T, cfg Config) *Plugin {
	t.Helper()
	p := &Plugin{keys: testKeys}
	p.config.Store(cfg.resolve())
	p.index.Store(testIndex(t))
	return p
}

func newCtx() *schemas.BifrostContext {
	return schemas.NewBifrostContext(context.Background(), schemas.NoDeadline)
}

func chatReq(provider, model string, fallbacks ...schemas.Fallback) *schemas.BifrostRequest {
	return &schemas.BifrostRequest{RequestType: schemas.ChatCompletionRequest,
		ChatRequest: &schemas.BifrostChatRequest{Provider: schemas.ModelProvider(provider), Model: model, Fallbacks: fallbacks}}
}

func respReq(provider, model string) *schemas.BifrostRequest {
	return &schemas.BifrostRequest{RequestType: schemas.ResponsesStreamRequest,
		ResponsesRequest: &schemas.BifrostResponsesRequest{Provider: schemas.ModelProvider(provider), Model: model}}
}

func changeType(ctx *schemas.BifrostContext) schemas.RequestType {
	v, _ := ctx.Value(schemas.BifrostContextKeyChangeRequestType).(schemas.RequestType)
	return v
}

func TestRequestTypeConversion(t *testing.T) {
	p := newTestPlugin(t, Config{})
	cases := []struct {
		name string
		req  *schemas.BifrostRequest
		want schemas.RequestType
	}{
		{"chat on responses model via alias", chatReq("opencode-go", "free"), schemas.ResponsesRequest},
		{"chat on responses model", chatReq("opencode-go", "resp-model"), schemas.ResponsesRequest},
		{"responses stream on chat model", respReq("opencode-go", "chat-model"), schemas.ChatCompletionRequest},
		{"chat on chat model", chatReq("opencode-go", "chat-model"), ""},
		{"responses on responses model", respReq("opencode-go", "resp-model"), ""},
		{"unknown model", chatReq("opencode-go", "nope"), ""},
		{"other provider", chatReq("openrouter", "resp-model"), ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := newCtx()
			if _, _, err := p.PreLLMHook(ctx, tc.req); err != nil {
				t.Fatal(err)
			}
			if got := changeType(ctx); got != tc.want {
				t.Fatalf("ChangeRequestType = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRedirectPrimaryAndFallbacks(t *testing.T) {
	p := newTestPlugin(t, Config{})
	req := chatReq("opencode-go", "smart",
		schemas.Fallback{Provider: "opencode-go", Model: "gem-model", KeyID: "pinned"},
		schemas.Fallback{Provider: "opencode-go", Model: "chat-model", KeyID: "pinned"},
		schemas.Fallback{Provider: "openrouter", Model: "msg-model"},
	)
	if err := p.PreRequestHook(newCtx(), req); err != nil {
		t.Fatal(err)
	}
	provider, model, fbs := req.GetRequestFields()
	if provider != "opencode-go-anthropic" || model != "msg-model" {
		t.Fatalf("primary = %s/%s", provider, model)
	}
	want := []schemas.Fallback{
		{Provider: "opencode-go-google", Model: "gem-model"},
		{Provider: "opencode-go", Model: "chat-model", KeyID: "pinned"},
		{Provider: "openrouter", Model: "msg-model"},
	}
	for i := range want {
		if fbs[i] != want[i] {
			t.Fatalf("fallback %d = %+v, want %+v", i, fbs[i], want[i])
		}
	}
}

func TestRedirectDisabled(t *testing.T) {
	empty := ""
	p := newTestPlugin(t, Config{MessagesProvider: &empty})
	req := chatReq("opencode-go", "msg-model")
	_ = p.PreRequestHook(newCtx(), req)
	if provider, _, _ := req.GetRequestFields(); provider != "opencode-go" {
		t.Fatalf("provider = %s, want unchanged", provider)
	}
}

func TestSessionResolution(t *testing.T) {
	empty := ""
	cases := []struct {
		name    string
		cfg     Config
		headers map[string]string
		session string
		want    string
	}{
		{"default", Config{}, nil, "", "default"},
		{"custom default", Config{DefaultSession: schemas.Ptr("team")}, nil, "", "team"},
		{"bifrost session wins", Config{}, nil, "s1", "s1"},
		{"client header wins", Config{}, map[string]string{"x-opencode-session": "c1"}, "s1", "c1"},
		{"control chars ignored", Config{}, map[string]string{"x-opencode-session": "bad\nvalue"}, "", "default"},
		{"empty default keeps uuid", Config{DefaultSession: &empty}, nil, "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := newTestPlugin(t, tc.cfg)
			ctx := newCtx()
			if tc.headers != nil {
				ctx.SetValue(schemas.BifrostContextKeyRequestHeaders, tc.headers)
			}
			if tc.session != "" {
				ctx.SetValue(schemas.BifrostContextKeySessionID, tc.session)
			}
			got := p.ensureSession(ctx)
			if tc.want == "" {
				if len(got) != 36 {
					t.Fatalf("session = %q, want a UUID", got)
				}
				return
			}
			if got != tc.want {
				t.Fatalf("session = %q, want %q", got, tc.want)
			}
			if again := p.ensureSession(ctx); again != got {
				t.Fatalf("second resolve = %q, want cached %q", again, got)
			}
		})
	}
}

func TestSessionNamespacing(t *testing.T) {
	if got := escapeSessionPart(`a:b\c`); got != `a\:b\\c` {
		t.Fatalf("escape = %q", got)
	}
}

func TestSessionHeaderPerAttempt(t *testing.T) {
	p := newTestPlugin(t, Config{})
	ctx := newCtx()
	client := map[string][]string{"x-foo": {"1"}}
	ctx.SetValue(schemas.BifrostContextKeyExtraHeaders, client)

	// Attempt 1: custom messages provider gets the session header on top of the caller's headers.
	if _, _, err := p.PreLLMHook(ctx, chatReq("opencode-go-anthropic", "msg-model")); err != nil {
		t.Fatal(err)
	}
	h := ctx.Value(schemas.BifrostContextKeyExtraHeaders).(map[string][]string)
	if h["x-opencode-session"][0] != "default" || h["x-foo"][0] != "1" {
		t.Fatalf("headers = %v", h)
	}
	if _, ok := client["x-opencode-session"]; ok {
		t.Fatal("caller's header map was modified")
	}

	// Attempt 2: another provider gets the caller's headers back unchanged.
	if _, _, err := p.PreLLMHook(ctx, chatReq("openrouter", "x")); err != nil {
		t.Fatal(err)
	}
	h = ctx.Value(schemas.BifrostContextKeyExtraHeaders).(map[string][]string)
	if _, ok := h["x-opencode-session"]; ok || h["x-foo"][0] != "1" {
		t.Fatalf("headers after restore = %v", h)
	}

	// No caller headers: restore clears the value entirely.
	ctx2 := newCtx()
	_, _, _ = p.PreLLMHook(ctx2, chatReq("opencode-go-google", "gem-model"))
	_, _, _ = p.PreLLMHook(ctx2, chatReq("opencode-go", "chat-model"))
	if v := ctx2.Value(schemas.BifrostContextKeyExtraHeaders); v != nil {
		t.Fatalf("headers after restore = %v, want none", v)
	}
}

func TestListModelsEnrichment(t *testing.T) {
	p := newTestPlugin(t, Config{})
	resp := &schemas.BifrostResponse{ListModelsResponse: &schemas.BifrostListModelsResponse{Data: []schemas.Model{
		{ID: "opencode-go/chat-model"},
		{ID: "opencode-go/free", Alias: schemas.Ptr("resp-model")},
		{ID: "opencode-go/unknown"},
		{ID: "opencode-go-anthropic/msg-model"},
		{ID: "opencode-go-google/gem-model"},
		{ID: "openrouter/chat-model"},
	}}}
	if _, _, err := p.PostLLMHook(newCtx(), resp, nil); err != nil {
		t.Fatal(err)
	}
	rows := resp.ListModelsResponse.Data
	if len(rows) != 4 {
		t.Fatalf("rows = %d, want routed providers hidden", len(rows))
	}
	chat := rows[0]
	if *chat.Name != "Chat Model" || *chat.ContextLength != 1000 || *chat.MaxOutputTokens != 100 {
		t.Fatalf("chat row = %+v", chat)
	}
	if *chat.Pricing.Prompt != "0.0000001500" || *chat.Pricing.Completion != "0.0000006000" || *chat.Pricing.InputCacheRead != "0.0000000030" {
		t.Fatalf("pricing = %+v", chat.Pricing)
	}
	if got := chat.Architecture.InputModalities; len(got) != 3 || got[0] != "text" || got[1] != "image" || got[2] != "file" {
		t.Fatalf("input modalities = %v", got)
	}
	if chat.AdditionalAttributes["pricing_note"] == "" || chat.AdditionalAttributes["opencode_recommended_api"] != "chat-completions" {
		t.Fatalf("attributes = %v", chat.AdditionalAttributes)
	}
	alias := rows[1]
	if alias.Name == nil || *alias.Name != "Responses Model" || *alias.ContextLength != 4000 || alias.ID != "opencode-go/free" {
		t.Fatalf("alias row = %+v", alias)
	}
	if rows[2].Name != nil {
		t.Fatal("unknown model was enriched")
	}
	if rows[3].Name != nil {
		t.Fatal("other provider's row was enriched")
	}
}

func TestDisabledKeysSkipped(t *testing.T) {
	keys := []schemas.Key{
		{Value: *schemas.NewSecretVar("sk-rotated"), Enabled: schemas.Ptr(false), Aliases: schemas.KeyAliases{"free": {ModelID: "msg-model"}}},
		{Value: *schemas.NewSecretVar("sk-live"), Aliases: schemas.KeyAliases{"free": {ModelID: "resp-model"}}},
	}
	p := &Plugin{keys: func(schemas.ModelProvider) []schemas.Key { return keys }}
	p.config.Store(Config{}.resolve())
	if got := p.apiKey("opencode-go"); got != "sk-live" {
		t.Fatalf("apiKey = %q, want the enabled key", got)
	}
	if got := p.resolveModel("opencode-go", "free"); got != "resp-model" {
		t.Fatalf("alias resolved to %q, want the enabled key's target", got)
	}
}

func TestRefreshKeepsLastGoodIndex(t *testing.T) {
	p := &Plugin{}
	p.config.Store(Config{}.resolve())
	fail := errors.New("upstream down")
	calls := 0
	p.fetchFunc = func(context.Context, string, string) (*modelIndex, error) {
		calls++
		if calls == 1 {
			return nil, fail
		}
		if calls == 2 {
			return testIndex(t), nil
		}
		return nil, fail
	}

	// Cold start failure: no index, requests pass through.
	if err := p.refresh(context.Background()); err == nil {
		t.Fatal("want error")
	}
	ctx := newCtx()
	_, _, _ = p.PreLLMHook(ctx, chatReq("opencode-go", "resp-model"))
	if changeType(ctx) != "" {
		t.Fatal("converted without an index")
	}

	if err := p.refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	good := p.index.Load()
	if err := p.refresh(context.Background()); err == nil {
		t.Fatal("want error")
	}
	if p.index.Load() != good {
		t.Fatal("failed refresh replaced the last good index")
	}
	ctx = newCtx()
	_, _, _ = p.PreLLMHook(ctx, chatReq("opencode-go", "resp-model"))
	if changeType(ctx) != schemas.ResponsesRequest {
		t.Fatal("last good index not used")
	}
}

func TestRefreshLoopStops(t *testing.T) {
	p := &Plugin{}
	p.config.Store(Config{}.resolve())
	p.fetchFunc = func(context.Context, string, string) (*modelIndex, error) { return testIndex(t), nil }
	p.start(context.Background())
	done := make(chan struct{})
	go func() { _ = p.Cleanup(); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Cleanup did not stop the refresh loop")
	}
	if p.index.Load() == nil {
		t.Fatal("initial fetch did not load the index")
	}
}

func TestParseIsLenient(t *testing.T) {
	ix := testIndex(t)
	if ix.lookup("broken-model") != nil || ix.lookup("chat-model") == nil {
		t.Fatal("a malformed entry should be skipped without dropping the rest")
	}
	p := pricingOf(ix.lookup("msg-model"))
	if p == nil || *p.InputCacheWrite != "0.0000018750" {
		t.Fatalf("cache write by TTL = %+v, want the shortest TTL's price", p)
	}
}

func TestRouteFallbackOrder(t *testing.T) {
	ix := testIndex(t)
	if r := ix.lookup("gem-model").route(); r != routeGoogle {
		t.Fatalf("gem-model route = %v", r)
	}
	if r := ix.lookup("emb-model").route(); r != routeNone {
		t.Fatalf("emb-model route = %v", r)
	}
}

func TestExpectedBaseURLs(t *testing.T) {
	got := expectedBaseURLs(Config{}.resolve(), testIndex(t))
	want := map[schemas.ModelProvider]string{
		"opencode-go":           "https://opencode.ai/inference/go/openai",
		"opencode-go-anthropic": "https://opencode.ai/inference/go/anthropic",
		"opencode-go-google":    "https://opencode.ai/inference/go/google/v1beta",
	}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for _, e := range got {
		if want[e.provider] != e.baseURL {
			t.Fatalf("%s: base_url %q, want %q", e.provider, e.baseURL, want[e.provider])
		}
	}
}
