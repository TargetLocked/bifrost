// Package opencodego routes OpenCode Go models to the upstream API each one is
// served on and fills OpenCode Go rows of /v1/models with OpenCode's metadata.
//
// OpenCode Go serves every model behind one key, but not on one API: its model
// list names each model's recommended_api (chat-completions, responses,
// messages, generate-content/interactions, ...). Bifrost's built-in opencode-go
// provider speaks OpenAI chat and responses only, and keeps only id, created
// and owned_by from the model list. This plugin:
//
//   - converts chat requests for responses-only models to Responses, and
//     responses requests for chat-only models to chat, on the built-in provider;
//   - sends messages models to a custom Anthropic-type provider and Gemini
//     models to a custom Gemini-type provider, both pointed at OpenCode Go;
//   - adds x-opencode-session on those custom providers, resolved exactly like
//     the built-in provider does, except that a request with no session
//     identity gets a configurable fixed default instead of a random UUID;
//   - fills OpenCode Go rows of /v1/models (alias rows included) with name,
//     description, limits, pricing, modalities and capabilities.
//
// The model list is fetched at start and refreshed periodically. It is kept in
// memory only; when a refresh fails the last good list stays in use.
package opencodego

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

const PluginName = "opencode-go-router"

const (
	defaultProvider         = "opencode-go"
	defaultModelsURL        = "https://opencode.ai/inference/go/v1/models"
	defaultMessagesProvider = "opencode-go-anthropic"
	defaultGoogleProvider   = "opencode-go-google"
	defaultSession          = "default"
	defaultRefresh          = modelcatalog.DefaultLiveModelsSyncInterval
	minRetry                = 15 * time.Second
	initialFetchTimeout     = 10 * time.Second
	fetchTimeout            = 20 * time.Second
)

// Config is the plugin's JSON configuration. Every field is optional.
type Config struct {
	// Provider is the built-in OpenCode Go provider's name. Default "opencode-go".
	Provider string `json:"provider,omitempty"`
	// ModelsURL is the OpenCode Go model list. Default
	// https://opencode.ai/inference/go/v1/models.
	ModelsURL string `json:"models_url,omitempty"`
	// RefreshIntervalSeconds is how often the model list is re-fetched. Default 3600,
	// the model catalog's default for re-fetching provider model lists.
	RefreshIntervalSeconds int `json:"refresh_interval_seconds,omitempty"`
	// MessagesProvider is the custom Anthropic-type provider that serves
	// messages models. Default "opencode-go-anthropic"; "" leaves them on the
	// built-in provider.
	MessagesProvider *string `json:"messages_provider,omitempty"`
	// GoogleProvider is the custom Gemini-type provider that serves
	// generate-content models. Default "opencode-go-google"; "" disables.
	GoogleProvider *string `json:"google_provider,omitempty"`
	// DefaultSession is the x-opencode-session value (before the virtual key
	// prefix) for requests that carry no session identity. Default "default";
	// "" keeps the built-in per-request UUID.
	DefaultSession *string `json:"default_session,omitempty"`
	// EnrichModels fills OpenCode Go rows of /v1/models. Default true.
	EnrichModels *bool `json:"enrich_models,omitempty"`
	// HideRoutedProviders drops the custom providers' own rows from /v1/models,
	// since their models are already listed under the built-in provider.
	// Default true.
	HideRoutedProviders *bool `json:"hide_routed_providers,omitempty"`
}

// settings is Config with defaults applied.
type settings struct {
	provider         schemas.ModelProvider
	modelsURL        string
	refresh          time.Duration
	messagesProvider schemas.ModelProvider
	googleProvider   schemas.ModelProvider
	session          string
	enrich           bool
	hideRouted       bool
}

func (s *settings) defaultSession() string { return s.session }

func (c Config) resolve() *settings {
	s := &settings{
		provider:         defaultProvider,
		modelsURL:        defaultModelsURL,
		refresh:          defaultRefresh,
		messagesProvider: defaultMessagesProvider,
		googleProvider:   defaultGoogleProvider,
		session:          defaultSession,
		enrich:           true,
		hideRouted:       true,
	}
	if v := strings.TrimSpace(c.Provider); v != "" {
		s.provider = schemas.ModelProvider(v)
	}
	if v := strings.TrimSpace(c.ModelsURL); v != "" {
		s.modelsURL = v
	}
	if c.RefreshIntervalSeconds > 0 {
		s.refresh = time.Duration(c.RefreshIntervalSeconds) * time.Second
	}
	if c.MessagesProvider != nil {
		s.messagesProvider = schemas.ModelProvider(strings.TrimSpace(*c.MessagesProvider))
	}
	if c.GoogleProvider != nil {
		s.googleProvider = schemas.ModelProvider(strings.TrimSpace(*c.GoogleProvider))
	}
	if c.DefaultSession != nil {
		s.session = strings.TrimSpace(*c.DefaultSession)
	}
	if c.EnrichModels != nil {
		s.enrich = *c.EnrichModels
	}
	if c.HideRoutedProviders != nil {
		s.hideRouted = *c.HideRoutedProviders
	}
	return s
}

// BaseURLFunc returns a provider's configured network base URL, "" when it
// has none. The plugin uses it to warn when a provider points somewhere other
// than where the model list says the provider's API family is served. It may be nil.
type BaseURLFunc func(provider schemas.ModelProvider) string

// KeysFunc returns a provider's configured keys. The plugin uses it to resolve
// key-level model aliases and to authenticate the model-list fetch. It may be nil.
type KeysFunc func(provider schemas.ModelProvider) []schemas.Key

// Plugin implements schemas.LLMPlugin.
type Plugin struct {
	config   atomic.Pointer[settings]
	index    atomic.Pointer[modelIndex]
	keys     KeysFunc
	baseURLs BaseURLFunc
	logger   schemas.Logger

	lastBaseURLReport atomic.Pointer[string]
	client            *http.Client

	cancel    context.CancelFunc
	wg        sync.WaitGroup
	fetchFunc func(ctx context.Context, url, apiKey string) (*modelIndex, error) // replaced in tests
}

// Init builds the plugin, fetches the model list once (bounded by a short
// timeout so a slow upstream cannot hold up start-up) and starts the refresh
// loop. A failed first fetch is not an error: requests pass through unchanged
// until a refresh succeeds.
func Init(ctx context.Context, cfg Config, logger schemas.Logger, keys KeysFunc, baseURLs BaseURLFunc) (*Plugin, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	p := &Plugin{
		keys:     keys,
		baseURLs: baseURLs,
		logger:   logger,
		client:   &http.Client{Timeout: fetchTimeout, Transport: transport},
	}
	p.fetchFunc = func(ctx context.Context, url, apiKey string) (*modelIndex, error) {
		return fetchIndex(ctx, p.client, url, apiKey)
	}
	p.config.Store(cfg.resolve())
	p.start(ctx)
	return p, nil
}

func (p *Plugin) start(parent context.Context) {
	if parent == nil {
		parent = context.Background()
	}
	loopCtx, cancel := context.WithCancel(context.WithoutCancel(parent))
	p.cancel = cancel

	firstCtx, firstCancel := context.WithTimeout(loopCtx, initialFetchTimeout)
	err := p.refresh(firstCtx)
	firstCancel()

	p.wg.Add(1)
	go p.refreshLoop(loopCtx, err == nil)
}

func (p *Plugin) refreshLoop(ctx context.Context, lastOK bool) {
	defer p.wg.Done()
	retry := minRetry
	for {
		interval := p.config.Load().refresh
		delay := interval
		if !lastOK {
			delay = min(retry, interval)
			retry = min(retry*2, interval)
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		fetchCtx, cancel := context.WithTimeout(ctx, fetchTimeout)
		lastOK = p.refresh(fetchCtx) == nil
		cancel()
		if lastOK {
			retry = minRetry
		}
	}
}

// refresh fetches the model list and swaps it in. On failure the previous list,
// if any, stays in use.
func (p *Plugin) refresh(ctx context.Context) error {
	cfg := p.config.Load()
	ix, err := p.fetchFunc(ctx, cfg.modelsURL, p.apiKey(cfg.provider))
	if err != nil {
		if prev := p.index.Load(); prev != nil {
			p.logWarn("opencode-go-router: model list refresh failed, keeping the list fetched at %s: %v", prev.fetchedAt.Format(time.RFC3339), err)
		} else {
			p.logWarn("opencode-go-router: model list fetch failed, requests pass through unchanged until it succeeds: %v", err)
		}
		return err
	}
	p.index.Store(ix)
	if p.logger != nil {
		p.logger.Debug("opencode-go-router: loaded %d models", len(ix.models))
	}
	p.checkBaseURLs(cfg, ix)
	return nil
}

// checkBaseURLs compares each provider's configured base URL with the base_url
// the model list gives for the API family that provider serves, and logs the
// mismatches. The report is logged again only when it changes.
func (p *Plugin) checkBaseURLs(cfg *settings, ix *modelIndex) {
	if p.baseURLs == nil || ix == nil {
		return
	}
	var problems []string
	for _, want := range expectedBaseURLs(cfg, ix) {
		got := strings.TrimRight(strings.TrimSpace(p.baseURLs(want.provider)), "/")
		// Paths are compared, not hosts, so a relay or proxy in front of OpenCode passes.
		if got != "" && urlPath(got) == urlPath(want.baseURL) {
			continue
		}
		if got == "" {
			got = "(provider default)"
		}
		problems = append(problems, fmt.Sprintf("%s serves %s models, so its base_url should be %s, not %s", want.provider, want.family, want.baseURL, got))
	}
	report := strings.Join(problems, "; ")
	if prev := p.lastBaseURLReport.Swap(&report); prev != nil && *prev == report {
		return
	}
	if report != "" {
		p.logWarn("opencode-go-router: %s", report)
	}
}

func urlPath(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	return strings.TrimRight(u.Path, "/")
}

type expectedBaseURL struct {
	provider schemas.ModelProvider
	family   string
	baseURL  string
}

// expectedBaseURLs derives, from the model list, the base URL each provider
// needs. The built-in provider and Anthropic append /v1/... to their base URL,
// so the list's ".../v1" is trimmed for them; Gemini appends /models/... to
// a base that already ends in /v1beta.
func expectedBaseURLs(cfg *settings, ix *modelIndex) []expectedBaseURL {
	type target struct {
		provider schemas.ModelProvider
		trimV1   bool
	}
	targets := map[apiRoute]target{
		routeChat:      {cfg.provider, true},
		routeResponses: {cfg.provider, true},
		routeMessages:  {cfg.messagesProvider, true},
		routeGoogle:    {cfg.googleProvider, false},
	}
	seen := map[schemas.ModelProvider]bool{}
	var out []expectedBaseURL
	for _, r := range []apiRoute{routeChat, routeResponses, routeMessages, routeGoogle} {
		t := targets[r]
		if t.provider == "" || seen[t.provider] {
			continue
		}
		base := ix.baseURLFor(r)
		if base == "" {
			continue
		}
		if t.trimV1 {
			base = strings.TrimSuffix(base, "/v1")
		}
		seen[t.provider] = true
		out = append(out, expectedBaseURL{provider: t.provider, family: r.String(), baseURL: base})
	}
	return out
}

func (p *Plugin) logWarn(format string, args ...any) {
	if p.logger != nil {
		p.logger.Warn(format, args...)
	}
}

func (p *Plugin) apiKey(provider schemas.ModelProvider) string {
	if p.keys == nil {
		return ""
	}
	for _, k := range p.keys(provider) {
		if !keyEnabled(k) {
			continue
		}
		if v := strings.TrimSpace(k.Value.GetValue()); v != "" {
			return v
		}
	}
	return ""
}

// keyEnabled reports whether a key is in use: Enabled unset means enabled.
// A disabled key is often one being rotated out, so it must not be used.
func keyEnabled(k schemas.Key) bool { return k.Enabled == nil || *k.Enabled }

// resolveModel maps a key-level alias of the built-in provider to the model ID
// it stands for. Enabled keys are checked in order and the first alias match wins;
// a model that is no alias is returned as is.
func (p *Plugin) resolveModel(provider schemas.ModelProvider, model string) string {
	if p.keys == nil || model == "" {
		return model
	}
	for _, k := range p.keys(provider) {
		if !keyEnabled(k) {
			continue
		}
		if ac := k.Aliases.ResolveConfig(model); ac != nil && ac.ModelID != "" {
			return ac.ModelID
		}
	}
	return model
}

// lookup returns the OpenCode model a built-in-provider request names, alias resolved.
func (p *Plugin) lookup(ix *modelIndex, provider schemas.ModelProvider, model string) (string, *ocModel) {
	real := p.resolveModel(provider, model)
	return real, ix.lookup(real)
}

// UpdateConfig replaces the configuration. The refresh loop picks up a new
// interval after its current wait.
func (p *Plugin) UpdateConfig(cfg Config) { p.config.Store(cfg.resolve()) }

func (p *Plugin) GetName() string { return PluginName }

func (p *Plugin) Cleanup() error {
	if p.cancel != nil {
		p.cancel()
	}
	p.wg.Wait()
	return nil
}

func isChat(t schemas.RequestType) bool {
	return t == schemas.ChatCompletionRequest || t == schemas.ChatCompletionStreamRequest
}

func isResponses(t schemas.RequestType) bool {
	return t == schemas.ResponsesRequest || t == schemas.ResponsesStreamRequest
}

// PreRequestHook moves messages and Gemini models, primary and fallbacks, from
// the built-in provider to the custom providers that speak their APIs. It runs
// once per request, after the routing rules have picked the chain.
func (p *Plugin) PreRequestHook(ctx *schemas.BifrostContext, req *schemas.BifrostRequest) error {
	if req == nil || !(isChat(req.RequestType) || isResponses(req.RequestType)) {
		return nil
	}
	ix := p.index.Load()
	if ix == nil {
		return nil
	}
	cfg := p.config.Load()
	provider, model, fallbacks := req.GetRequestFields()
	if np, nm, ok := p.redirect(ix, cfg, provider, model); ok {
		req.SetProvider(np)
		req.SetModel(nm)
		logCtx(ctx, fmt.Sprintf("opencode-go model %s is served on its own API: sending %s/%s to %s/%s", nm, provider, model, np, nm))
	}
	var changed []schemas.Fallback
	for i, fb := range fallbacks {
		np, nm, ok := p.redirect(ix, cfg, fb.Provider, fb.Model)
		if !ok {
			continue
		}
		if changed == nil {
			changed = slices.Clone(fallbacks)
		}
		changed[i].Provider, changed[i].Model = np, nm
		// A key pin names a key of the built-in provider, which the custom provider does not have.
		changed[i].KeyID = ""
		logCtx(ctx, fmt.Sprintf("opencode-go fallback %d: sending %s/%s to %s/%s", i+1, fb.Provider, fb.Model, np, nm))
	}
	if changed != nil {
		req.SetFallbacks(changed)
	}
	return nil
}

func (p *Plugin) redirect(ix *modelIndex, cfg *settings, provider schemas.ModelProvider, model string) (schemas.ModelProvider, string, bool) {
	if provider != cfg.provider {
		return "", "", false
	}
	real, m := p.lookup(ix, provider, model)
	if m == nil {
		return "", "", false
	}
	switch m.route() {
	case routeMessages:
		if cfg.messagesProvider != "" {
			return cfg.messagesProvider, real, true
		}
	case routeGoogle:
		if cfg.googleProvider != "" {
			return cfg.googleProvider, real, true
		}
	}
	return "", "", false
}

// PreLLMHook runs once per attempt. On the built-in provider it picks the
// request type the model is served on; on the custom providers it adds the
// session header. Every OpenCode attempt resolves the session first, so the
// configured default applies to the built-in provider as well.
func (p *Plugin) PreLLMHook(ctx *schemas.BifrostContext, req *schemas.BifrostRequest) (*schemas.BifrostRequest, *schemas.LLMPluginShortCircuit, error) {
	if ctx == nil || req == nil {
		return req, nil, nil
	}
	cfg := p.config.Load()
	provider, model, _ := req.GetRequestFields()

	switch {
	case provider == cfg.provider:
		restoreExtraHeaders(ctx)
		p.ensureSession(ctx)
		ix := p.index.Load()
		if ix == nil {
			return req, nil, nil
		}
		real, m := p.lookup(ix, provider, model)
		if m == nil {
			return req, nil, nil
		}
		switch r := m.route(); {
		case isChat(req.RequestType) && r == routeResponses:
			ctx.SetValue(schemas.BifrostContextKeyChangeRequestType, schemas.ResponsesRequest)
			logCtx(ctx, fmt.Sprintf("opencode-go model %s is served on responses: converting the chat request", real))
		case isResponses(req.RequestType) && r == routeChat:
			ctx.SetValue(schemas.BifrostContextKeyChangeRequestType, schemas.ChatCompletionRequest)
			logCtx(ctx, fmt.Sprintf("opencode-go model %s is served on chat-completions: converting the responses request", real))
		}
	case provider != "" && (provider == cfg.messagesProvider || provider == cfg.googleProvider):
		setSessionHeader(ctx, p.ensureSession(ctx))
	default:
		restoreExtraHeaders(ctx)
	}
	return req, nil, nil
}

// PostLLMHook fills OpenCode Go rows of list-models and model-retrieve
// responses and drops the custom providers' own rows.
func (p *Plugin) PostLLMHook(ctx *schemas.BifrostContext, resp *schemas.BifrostResponse, bifrostErr *schemas.BifrostError) (*schemas.BifrostResponse, *schemas.BifrostError, error) {
	if resp == nil {
		return resp, bifrostErr, nil
	}
	cfg := p.config.Load()
	if lm := resp.ListModelsResponse; lm != nil {
		p.processList(cfg, lm)
	}
	if mr := resp.ModelRetrieveResponse; mr != nil && cfg.enrich {
		p.enrichRow(cfg, p.index.Load(), &mr.Model)
	}
	return resp, bifrostErr, nil
}

func (p *Plugin) processList(cfg *settings, lm *schemas.BifrostListModelsResponse) {
	if cfg.hideRouted {
		lm.Data = slices.DeleteFunc(lm.Data, func(m schemas.Model) bool {
			return hasProviderPrefix(m.ID, cfg.messagesProvider) || hasProviderPrefix(m.ID, cfg.googleProvider)
		})
	}
	if !cfg.enrich {
		return
	}
	ix := p.index.Load()
	if ix == nil {
		return
	}
	for i := range lm.Data {
		p.enrichRow(cfg, ix, &lm.Data[i])
	}
}

func (p *Plugin) enrichRow(cfg *settings, ix *modelIndex, row *schemas.Model) {
	if ix == nil || !hasProviderPrefix(row.ID, cfg.provider) {
		return
	}
	id := strings.TrimPrefix(row.ID, string(cfg.provider)+"/")
	if row.Alias != nil && *row.Alias != "" {
		id = *row.Alias
	}
	enrichModel(row, ix.lookup(id))
}

func hasProviderPrefix(id string, provider schemas.ModelProvider) bool {
	return provider != "" && strings.HasPrefix(id, string(provider)+"/")
}

func logCtx(ctx *schemas.BifrostContext, msg string) {
	if ctx != nil {
		ctx.Log(schemas.LogLevelInfo, msg)
	}
}
