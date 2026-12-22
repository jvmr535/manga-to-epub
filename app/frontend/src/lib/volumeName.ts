// Formato do nome dos volumes gerados no montador.
// O nome = prefixo + número (ex.: "001", "V001", "Volume 01", "1"). No disco a
// pasta fica "<Manga> <nome>" (ex.: "Manga 001"), pois o backend junta título +
// nome do volume. A numeração é sempre incremental; só muda a forma de escrever.

export type VolumePrefix = 'none' | 'v' | 'volume'
export type VolumeDigits = 1 | 2 | 3

export interface VolumeNameFormat {
  prefix: VolumePrefix
  digits: VolumeDigits
}

/** Padrão do projeto: só os 3 dígitos, sem prefixo (ex.: "001"). */
export const DEFAULT_VOLUME_FORMAT: VolumeNameFormat = {
  prefix: 'none',
  digits: 3,
}

/** Opções do dropdown de prefixo. */
export const PREFIX_OPTIONS: { value: VolumePrefix; label: string }[] = [
  { value: 'none', label: 'Nada' },
  { value: 'v', label: 'V' },
  { value: 'volume', label: 'Volume' },
]

/** Opções do dropdown da forma dos números. */
export const DIGITS_OPTIONS: { value: VolumeDigits; label: string }[] = [
  { value: 3, label: '001' },
  { value: 2, label: '01' },
  { value: 1, label: '1' },
]

function prefixString(prefix: VolumePrefix): string {
  if (prefix === 'v') return 'V'
  if (prefix === 'volume') return 'Volume '
  return ''
}

/**
 * Extrai o primeiro número (inteiro ou decimal, ex.: "2", "002.1") de um texto.
 */
function parseNumberString(s: string): number | null {
  const m = s.match(/\d+(?:\.\d+)?/)
  return m ? parseFloat(m[0]) : null
}

/** Formata um número de volume preservando a parte decimal (ex.: 2.1 → "002.1"). */
export function formatVolumeNumber(
  num: number,
  digits: VolumeDigits,
): string {
  const [intPart, decPart] = String(num).split('.')
  const paddedInt =
    digits === 1 ? intPart : intPart.padStart(digits, '0')
  return decPart !== undefined ? `${paddedInt}.${decPart}` : paddedInt
}

/** Gera o nome de um volume a partir do seu número (1-based) e do formato. */
export function formatVolumeName(num: number, fmt: VolumeNameFormat): string {
  return prefixString(fmt.prefix) + formatVolumeNumber(num, fmt.digits)
}

/**
 * Reaplica o formato a um nome já existente preservando o número intrínseco
 * (ex.: o volume 15 da fonte continua 15, e 2.1 continua 2.1 — só muda
 * prefixo/zeros à esquerda). Nomes sem dígitos (rótulos livres) ficam intactos.
 */
export function reformatVolumeName(
  name: string,
  fmt: VolumeNameFormat,
): string {
  const num = parseNumberString(name)
  if (num === null) return name
  return formatVolumeName(num, fmt)
}

/** Exemplo mostrado no seletor: "Manga 001", "Manga V001", etc. */
export function volumeNameExample(fmt: VolumeNameFormat): string {
  return `Manga ${formatVolumeName(1, fmt)}`
}

/**
 * Número intrínseco de um volume a partir do seu nome ("001", "Volume 01",
 * "V15", "002.1" → 1, 1, 15, 2.1). Independe de prefixo/zeros à esquerda —
 * serve para casar o mesmo volume entre a seleção pendente e a pasta em disco.
 * null = sem dígitos.
 */
export function volumeNumber(name: string): number | null {
  return parseNumberString(name)
}

/**
 * Gera os dois nomes ao dividir um volume ao meio (ex.: "002" → ["002.1", "002.2"],
 * "Volume 2" → ["Volume 2.1", "Volume 2.2"], "V02" → ["V02.1", "V02.2"]).
 */
export function splitVolumeName(name: string): [string, string] {
  const trimmed = name.trim()
  return [`${trimmed}.1`, `${trimmed}.2`]
}

/**
 * Divide uma lista de capítulos ao meio:
 * - Par (ex.: 10): 5 na primeira metade, 5 na segunda.
 * - Ímpar (ex.: 11): 6 na primeira metade (ceil), 5 na segunda (floor).
 */
export function splitChaptersInHalf<T>(chapters: T[]): [T[], T[]] {
  const mid = Math.ceil(chapters.length / 2)
  return [chapters.slice(0, mid), chapters.slice(mid)]
}

/**
 * Deduz o formato a partir de um nome já gerado (para o seletor refletir uma
 * montagem carregada do disco). Heurística boa o suficiente para as saídas do
 * próprio app; retorna null quando o nome não tem número.
 */
export function inferVolumeFormat(name: string): VolumeNameFormat | null {
  const m = name.match(/\d+/)
  if (!m) return null
  let prefix: VolumePrefix = 'none'
  if (/^volume\s/i.test(name)) prefix = 'volume'
  else if (/^v\d/i.test(name)) prefix = 'v'
  const digitsStr = m[0]
  // Zero à esquerda indica zero-padding do tamanho da string; sem zero = sem pad.
  const digits: VolumeDigits =
    digitsStr.length >= 2 && digitsStr[0] === '0'
      ? (Math.min(3, digitsStr.length) as VolumeDigits)
      : 1
  return { prefix, digits }
}
