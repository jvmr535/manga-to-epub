import { API_BASE } from '~/api/client'

// Base pública de cada fonte, usada para montar URLs de thumbnail relativas.
const SOURCE_BASE: Record<string, string> = {
  mangadex: 'https://uploads.mangadex.org',
  comickz: 'https://comickz.co.uk',
}

// thumbSrc resolve a URL da capa.
// Para o ComickZ, o CDN exige Referer: https://comickz.co.uk/, então passamos
// pelo proxy local do backend (/api/image).
export function thumbSrc(source: string, url: string): string {
  if (!url) return ''
  const resolved = url.startsWith('http') ? url : (SOURCE_BASE[source] ?? '') + url
  if (source === 'comickz') {
    return `${API_BASE}/api/image?source=comickz&url=${encodeURIComponent(resolved)}`
  }
  return resolved
}
