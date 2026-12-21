package domain

import (
	"context"
	"strings"
)

type langCtxKey struct{}

// WithLang attaches the preferred translation language ("pt-br" or "en") to ctx.
func WithLang(ctx context.Context, lang string) context.Context {
	return context.WithValue(ctx, langCtxKey{}, NormalizeLang(lang))
}

// LangFromContext reads the preferred translation language from ctx (default "pt-br").
func LangFromContext(ctx context.Context) string {
	if v, ok := ctx.Value(langCtxKey{}).(string); ok && v != "" {
		return NormalizeLang(v)
	}
	return "pt-br"
}

// NormalizeLang normalizes user-supplied language codes to "pt-br" or "en".
func NormalizeLang(lang string) string {
	l := strings.ToLower(strings.TrimSpace(lang))
	if l == "en" || strings.HasPrefix(l, "en-") {
		return "en"
	}
	return "pt-br"
}
