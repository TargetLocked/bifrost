package opencodego

import (
	"maps"
	"strings"

	"github.com/google/uuid"
	"github.com/maximhq/bifrost/core/providers/opencode"
	"github.com/maximhq/bifrost/core/schemas"
)

// ctxKeyOriginalExtraHeaders holds the request's own extra headers (the caller's
// x-bf-eh-* set, or none) as they were before this plugin first touched them, so
// an attempt on a provider outside the OpenCode family gets them back unchanged.
const ctxKeyOriginalExtraHeaders schemas.BifrostContextKey = "opencodego-original-extra-headers"

type savedExtraHeaders struct {
	headers map[string][]string
}

// ensureSession resolves the request's x-opencode-session value once and caches
// it in the same context slot the built-in OpenCode provider reads, so the
// built-in provider and the routed Anthropic/Gemini providers all send one value
// for the whole request, fallbacks included.
//
// Resolution follows the built-in provider's order (the client's own
// x-opencode-session header, then Bifrost's session ID: x-bf-session-id or a
// coding harness's session header), but when neither is present it uses the
// configured default instead of a per-request UUID. With an empty default the
// UUID behaviour is kept. Whichever wins is qualified with the virtual key ID,
// exactly as the built-in provider does, so tenants do not share a session.
//
// The context slot is documented as written only by the OpenCode provider. This
// plugin fills it first, with the same format, so that provider reuses it.
func (p *Plugin) ensureSession(ctx *schemas.BifrostContext) string {
	if ctx == nil {
		return ""
	}
	return ctx.GetOrStoreOpencodeSession(func() string {
		return resolveSession(ctx, p.config.Load().defaultSession())
	})
}

func resolveSession(ctx *schemas.BifrostContext, defaultSession string) string {
	if headers, ok := ctx.Value(schemas.BifrostContextKeyRequestHeaders).(map[string]string); ok {
		if v, ok := schemas.NormalizeSessionID(headers[opencode.OpencodeSessionHeader]); ok && safeHeaderValue(v) {
			return namespaceSession(ctx, v)
		}
	}
	if v, ok := ctx.Value(schemas.BifrostContextKeySessionID).(string); ok && v != "" && safeHeaderValue(v) {
		return namespaceSession(ctx, v)
	}
	if defaultSession != "" {
		return namespaceSession(ctx, defaultSession)
	}
	return namespaceSession(ctx, uuid.New().String())
}

// safeHeaderValue rejects control characters, as the built-in provider does.
func safeHeaderValue(v string) bool {
	for i := 0; i < len(v); i++ {
		if v[i] < 0x20 || v[i] == 0x7f {
			return false
		}
	}
	return true
}

// namespaceSession mirrors the built-in provider's "<vk-id>:<value>" format,
// escaping both parts so the only literal ':' is the separator.
func namespaceSession(ctx *schemas.BifrostContext, value string) string {
	grant := ctx.Grant()
	if grant == nil {
		return value
	}
	identity := grant.Identity()
	if identity == nil {
		return value
	}
	vk := identity.VirtualKey()
	if vk == nil || strings.TrimSpace(vk.ID) == "" || !safeHeaderValue(vk.ID) {
		return value
	}
	return escapeSessionPart(vk.ID) + ":" + escapeSessionPart(value)
}

func escapeSessionPart(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	return strings.ReplaceAll(s, ":", `\:`)
}

// saveOriginalExtraHeaders records the request's extra headers the first time
// this plugin is about to change them, and returns that record.
func saveOriginalExtraHeaders(ctx *schemas.BifrostContext) *savedExtraHeaders {
	if saved, ok := ctx.Value(ctxKeyOriginalExtraHeaders).(*savedExtraHeaders); ok {
		return saved
	}
	saved := &savedExtraHeaders{}
	if h, ok := ctx.Value(schemas.BifrostContextKeyExtraHeaders).(map[string][]string); ok {
		saved.headers = h
	}
	ctx.SetValue(ctxKeyOriginalExtraHeaders, saved)
	return saved
}

// setSessionHeader adds x-opencode-session to this attempt's upstream headers,
// on top of the caller's own extra headers. A session header the caller sent
// through x-bf-eh-* is replaced, since the resolved value already prefers it.
func setSessionHeader(ctx *schemas.BifrostContext, session string) {
	saved := saveOriginalExtraHeaders(ctx)
	merged := make(map[string][]string, len(saved.headers)+1)
	for k, v := range saved.headers {
		if strings.EqualFold(k, opencode.OpencodeSessionHeader) {
			continue
		}
		merged[k] = v
	}
	merged[opencode.OpencodeSessionHeader] = []string{session}
	ctx.SetValue(schemas.BifrostContextKeyExtraHeaders, merged)
}

// restoreExtraHeaders undoes setSessionHeader for an attempt on another
// provider. It does nothing when this plugin never changed the headers.
func restoreExtraHeaders(ctx *schemas.BifrostContext) {
	saved, ok := ctx.Value(ctxKeyOriginalExtraHeaders).(*savedExtraHeaders)
	if !ok {
		return
	}
	if saved.headers == nil {
		ctx.ClearValue(schemas.BifrostContextKeyExtraHeaders)
		return
	}
	ctx.SetValue(schemas.BifrostContextKeyExtraHeaders, maps.Clone(saved.headers))
}
