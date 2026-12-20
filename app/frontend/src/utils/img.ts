// Base pública de cada fonte, usada para montar URLs de thumbnail relativas.
const SOURCE_BASE: Record<string, string> = {
  mangadex: 'https://uploads.mangadex.org',
}

// thumbSrc resolve a URL da capa.
export function thumbSrc(source: string, url: string): string {
  if (!url) return ''
  if (url.startsWith('http')) return url
  const base = SOURCE_BASE[source] ?? ''
  return base + url
}
