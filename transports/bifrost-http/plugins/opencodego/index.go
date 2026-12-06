package opencodego

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

// apiRoute is the upstream API family a model is served on, taken from the
// model's recommended_api in the OpenCode Go model list.
type apiRoute int

const (
	routeNone      apiRoute = iota // not routed by this plugin (embeddings, systemone, unknown)
	routeChat                      // /openai/v1/chat/completions
	routeResponses                 // /openai/v1/responses
	routeMessages                  // /anthropic/v1/messages
	routeGoogle                    // /google/v1beta (generateContent / interactions)
)

func (r apiRoute) String() string {
	switch r {
	case routeChat:
		return "chat-completions"
	case routeResponses:
		return "responses"
	case routeMessages:
		return "messages"
	case routeGoogle:
		return "google"
	default:
		return "none"
	}
}

func routeFromAPI(api string) apiRoute {
	switch api {
	case "chat-completions":
		return routeChat
	case "responses":
		return routeResponses
	case "messages":
		return routeMessages
	case "generate-content", "interactions":
		return routeGoogle
	default:
		return routeNone
	}
}

// ocModel is the subset of an OpenCode Go /v1/models entry the plugin uses.
type ocModel struct {
	ID          string `json:"id"`
	Created     *int64 `json:"created"`
	OwnedBy     string `json:"owned_by"`
	Name        string `json:"name"`
	CanonicalID string `json:"canonical_id"`
	Type        string `json:"type"`
	Description string `json:"description"`
	Family      string `json:"family"`
	OpenWeights *bool  `json:"open_weights"`
	Knowledge   string `json:"knowledge"`
	ReleaseDate string `json:"release_date"`
	Modalities  struct {
		Input  []string `json:"input"`
		Output []string `json:"output"`
	} `json:"modalities"`
	Capabilities struct {
		Tools *struct {
			Supported bool `json:"supported"`
		} `json:"tools"`
		Reasoning *struct {
			Supported bool     `json:"supported"`
			Effort    []string `json:"effort"`
		} `json:"reasoning"`
		StructuredOutput bool `json:"structured_output"`
		Temperature      bool `json:"temperature"`
		TopP             bool `json:"top_p"`
		TopK             bool `json:"top_k"`
	} `json:"capabilities"`
	Limit struct {
		Context int `json:"context"`
		Input   int `json:"input"`
		Output  int `json:"output"`
	} `json:"limit"`
	Cost struct {
		Text *struct {
			Input *struct {
				Price     *price            `json:"price"`
				Cache     *ocCacheCost      `json:"cache"`
				Overrides []json.RawMessage `json:"overrides"`
			} `json:"input"`
			Output *struct {
				Price     *price            `json:"price"`
				Overrides []json.RawMessage `json:"overrides"`
			} `json:"output"`
		} `json:"text"`
		Multipliers []json.RawMessage `json:"multipliers"`
	} `json:"cost"`
	API            map[string]json.RawMessage `json:"api"`
	RecommendedAPI string                     `json:"recommended_api"`
}

type ocCacheCost struct {
	Read  *price `json:"read"`
	Write *price `json:"write"`
}

// price is a USD-per-million-token price. OpenCode gives most prices as a
// number, but some (cache writes) as a map from cache TTL to price, such as
// {"5m": 1.875, "1h": 3}. For a map the shortest TTL's price is used, as that
// is the default cache write. Anything else decodes as no price.
type price struct {
	value float64
}

func (p *price) UnmarshalJSON(b []byte) error {
	var n float64
	if err := json.Unmarshal(b, &n); err == nil {
		p.value = n
		return nil
	}
	var byTTL map[string]float64
	if err := json.Unmarshal(b, &byTTL); err != nil || len(byTTL) == 0 {
		return nil
	}
	best, bestTTL := 0.0, time.Duration(-1)
	for ttl, v := range byTTL {
		d, err := time.ParseDuration(ttl)
		if err != nil {
			d = time.Duration(1 << 62) // unknown TTL format: least preferred
		}
		if bestTTL < 0 || d < bestTTL || (d == bestTTL && v < best) {
			best, bestTTL = v, d
		}
	}
	p.value = best
	return nil
}

// route returns the API family the model should be called on: its
// recommended_api, or, when that names no family this plugin routes, the first
// family the model lists in a fixed preference order.
func (m *ocModel) route() apiRoute {
	if r := routeFromAPI(m.RecommendedAPI); r != routeNone {
		return r
	}
	for _, api := range []string{"chat-completions", "responses", "messages", "generate-content", "interactions"} {
		if _, ok := m.API[api]; ok {
			return routeFromAPI(api)
		}
	}
	return routeNone
}

// apiBaseURL returns the base_url the model list gives for one of the model's APIs.
func (m *ocModel) apiBaseURL(api string) string {
	raw, ok := m.API[api]
	if !ok {
		return ""
	}
	var entry struct {
		BaseURL string `json:"base_url"`
	}
	if json.Unmarshal(raw, &entry) != nil {
		return ""
	}
	return strings.TrimRight(strings.TrimSpace(entry.BaseURL), "/")
}

// conditionalPricing reports whether the model's price changes with time of day
// or context length, which the flat per-token pricing fields cannot express.
func (m *ocModel) conditionalPricing() bool {
	if len(m.Cost.Multipliers) > 0 {
		return true
	}
	if t := m.Cost.Text; t != nil {
		if t.Input != nil && len(t.Input.Overrides) > 0 {
			return true
		}
		if t.Output != nil && len(t.Output.Overrides) > 0 {
			return true
		}
	}
	return false
}

// modelIndex is an immutable snapshot of the OpenCode Go model list.
type modelIndex struct {
	models    map[string]*ocModel
	fetchedAt time.Time
}

// baseURLFor returns the base_url models routed to r are served on, taken from
// the first model (by ID) that is routed there and lists one.
func (ix *modelIndex) baseURLFor(r apiRoute) string {
	if ix == nil {
		return ""
	}
	ids := make([]string, 0, len(ix.models))
	for id := range ix.models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		m := ix.models[id]
		if m.route() != r {
			continue
		}
		for api := range m.API {
			if routeFromAPI(api) == r {
				if u := m.apiBaseURL(api); u != "" {
					return u
				}
			}
		}
	}
	return ""
}

func (ix *modelIndex) lookup(id string) *ocModel {
	if ix == nil {
		return nil
	}
	return ix.models[id]
}

// fetchIndex downloads and parses the OpenCode Go model list. apiKey may be
// empty: the list is public today, and an empty key sends no Authorization.
func fetchIndex(ctx context.Context, client *http.Client, url, apiKey string) (*modelIndex, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("model list returned HTTP %d", resp.StatusCode)
	}
	return parseIndex(body)
}

func parseIndex(body []byte) (*modelIndex, error) {
	var list struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		return nil, fmt.Errorf("decode model list: %w", err)
	}
	// One malformed or reshaped entry must not cost the whole list: skip it.
	models := make(map[string]*ocModel, len(list.Data))
	for _, raw := range list.Data {
		m := &ocModel{}
		if err := json.Unmarshal(raw, m); err != nil || strings.TrimSpace(m.ID) == "" {
			continue
		}
		models[m.ID] = m
	}
	if len(models) == 0 {
		return nil, fmt.Errorf("model list has no models")
	}
	return &modelIndex{models: models, fetchedAt: time.Now()}, nil
}
