# opencode-go-router

A Bifrost plugin for OpenCode Go. It sends each model to the API OpenCode serves it on, sends a stable `x-opencode-session`, and fills the OpenCode Go rows of `/v1/models` with OpenCode's own metadata.

It is compiled into `bifrost-http` and turned on from `config.json`. It has no path because it is not a `.so` file.

## What it does

The plugin reads OpenCode Go's model list at start-up and then every `refresh_interval_seconds`. It keeps the list in memory only. When a refresh fails, it keeps using the last list it fetched. If the first fetch fails, requests pass through unchanged until a fetch succeeds.

Each model is routed by the `recommended_api` field in that list:

| Model's API | Chat request | Responses request |
|---|---|---|
| `chat-completions` | unchanged | converted to chat (built-in provider) |
| `responses` | converted to Responses (built-in provider) | unchanged |
| `messages` | sent to `messages_provider` | sent to `messages_provider` |
| `generate-content` / `interactions` | sent to `google_provider` | sent to `google_provider` |
| embeddings, systemone, unknown | unchanged | unchanged |

The routing rules apply to the primary model and to every fallback. Key-level aliases are resolved first, so an alias such as `opencode-go/haiku` is routed by the model it maps to. If a fallback that pins a key is moved to a custom provider, the pin is dropped, because the custom provider does not have that key.

### Session header

`x-opencode-session` is worked out once per request and reused on every attempt, including the custom providers. The first match wins:

1. the client's own `x-opencode-session` header;
2. Bifrost's session ID, from `x-bf-session-id` or a coding harness's session header;
3. `default_session` (default `default`).

The value is prefixed with the virtual key ID, as `<vk-id>:<value>`, so tenants never share a session. Set `default_session` to `""` to get the built-in per-request UUID instead.

### Model metadata

For OpenCode Go rows in `/v1/models` and `/v1/models/{id}`, including alias rows, the plugin fills in:

- name, description and canonical slug
- context and output limits
- architecture and modalities
- pricing, converted from USD per million tokens to per-token values
- reasoning efforts, supported parameters and supported methods
- `additional_attributes`: the recommended and routed API, family, release date and knowledge cutoff

Some models change price by time of day or context length. Their rows show the base rate and add `additional_attributes.pricing_note`.

## Configuration

```json
{
  "providers": {
    "opencode-go": {
      "keys": [{ "name": "opencode-go-key", "value": "env.OPENCODE_API_KEY", "models": ["*"], "weight": 1.0,
                 "aliases": { "haiku": "claude-haiku-5-5" } }],
      "network_config": { "base_url": "https://opencode.ai/zen/go" }
    },
    "opencode-go-anthropic": {
      "custom_provider_config": {
        "base_provider_type": "anthropic",
        "allowed_requests": { "list_models": false, "chat_completion": true, "chat_completion_stream": true,
                              "responses": true, "responses_stream": true, "count_tokens": true }
      },
      "network_config": { "base_url": "https://opencode.ai/zen/go/anthropic" },
      "keys": [{ "name": "opencode-go-anthropic-key", "value": "env.OPENCODE_API_KEY", "models": ["*"], "weight": 1.0 }]
    },
    "opencode-go-google": {
      "custom_provider_config": {
        "base_provider_type": "gemini",
        "allowed_requests": { "list_models": false, "chat_completion": true, "chat_completion_stream": true,
                              "responses": true, "responses_stream": true, "count_tokens": true }
      },
      "network_config": { "base_url": "https://opencode.ai/zen/go/google/v1beta" },
      "keys": [{ "name": "opencode-go-google-key", "value": "env.OPENCODE_API_KEY", "models": ["*"], "weight": 1.0 }]
    }
  },
  "plugins": [
    {
      "name": "opencode-go-router",
      "enabled": true,
      "config": {
        "models_url": "https://opencode.ai/zen/go/v1/models",
        "refresh_interval_seconds": 3600,
        "messages_provider": "opencode-go-anthropic",
        "google_provider": "opencode-go-google",
        "default_session": "default",
        "enrich_models": true,
        "hide_routed_providers": true
      }
    }
  ]
}
```

Every field in the plugin's `config` is optional, and the values above are the defaults. Keep these in step:

- **`models_url`:** set it to the built-in provider's `base_url` + `/v1/models`.
- **Custom providers' `base_url`:** the same base, with `/anthropic` or `/google/v1beta` added.
- **Key names:** must be unique across all providers.
- **Virtual keys:** each one that uses OpenCode Go must also allow the two custom providers.
- **`hide_routed_providers`:** removes the custom providers' own rows from `/v1/models`, since their models are already listed under `opencode-go`.

## Notes

- The plugin writes the request's OpenCode session to the same context slot the built-in provider uses. That way the provider and the plugin send the same value. Core marks this slot as provider-only, so check this behaviour again after upgrading Bifrost.
- The custom providers authenticate with the same OpenCode key: Anthropic sends it as `x-api-key` and Gemini as `x-goog-api-key`. OpenCode Go accepts both.
