# alias-catalog

A fork plugin that lists model aliases in `/v1/models`, and can list nothing else.

It is compiled into `bifrost-http` and has no path. The web UI's **Models → Aliases** page manages both the aliases and this plugin, so it rarely needs to be configured by hand.

## Aliases are routing rules

An alias is a routing rule of one fixed shape:

| Field | Value |
|---|---|
| `name` | `alias/<slug>` |
| `cel_expression` | `model == "<slug>" && provider == ""` |
| `targets` | one or more provider/model pairs, weights summing to 1 |
| `fallbacks` | an ordered `provider/model` chain, optional |
| `scope` | `global` or `virtual_key` |

The Aliases page edits an alias as one ordered list of models: the first is saved as the only target, the rest as `fallbacks`. An alias that splits traffic over several weighted targets still routes and is still listed, but is edited on the Routing Rules page.

**Sort providers** on that page applies one provider order to every alias at once: each alias's models are sorted to match, and models of the same provider keep their order.

The routing engine does all the routing. This plugin only makes the slugs visible to clients that discover models through the list endpoint.

The `provider == ""` condition limits the rule to the bare slug. A request for `openrouter/<slug>` names its provider, so it skips the alias and goes where it names.

On the OpenAI, Anthropic and Bifrost `/v1` routes, a bare model name reaches the rules with no provider. Two cases are different:

- The Gemini-SDK routes (`/genai/...`) fill in a default provider before the rules run, so an alias does not match there.
- A client that sends the `x-model-provider` header sets the provider itself, so an alias does not match either.

## What the plugin lists

For each enabled alias the caller can see, the plugin adds one row with the slug as both its ID and its name. A caller sees global aliases, plus those scoped to its own virtual key; a virtual-key alias wins over a global alias with the same slug.

The row copies the metadata of the alias's heaviest target: limits, pricing, modalities and attributes. When that target is not in its provider's listing, the row is bare. Its `additional_attributes` add:

- `alias_primary`
- `alias_targets`
- `alias_fallbacks`

The row is added to the listing of the primary target's provider. So a virtual key that cannot reach that provider does not see the alias.

With `aliases_only`, every row except the alias rows is dropped. This changes what clients see listed, not what they may call. Bifrost's own model discovery skips the plugin pipeline, so it is not affected.

## Configuration

```json
{
  "plugins": [
    { "name": "alias-catalog", "enabled": true, "placement": "pre_builtin", "config": { "aliases_only": false } }
  ]
}
```

Use `"placement": "pre_builtin"`. Post-hooks run in reverse order, so this placement makes the plugin's post-hook run after every other plugin's. It then copies rows that other plugins, such as `opencode-go-router`, have already filled in. The Aliases page sets this placement itself and offers a fix when it differs.

Rules named `alias/...` that no longer have the alias shape still route, but are not listed. The Aliases page shows them as read-only, with a link to the Routing Rules page.
