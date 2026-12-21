import { useSyncExternalStore } from 'react'
import type { ExportFormat } from '~/api/client'

const STORAGE_KEY = 'mm_export_format'
const VALID: ExportFormat[] = ['epub', 'pdf', 'both']

function readStored(): ExportFormat {
  if (typeof window === 'undefined') return 'epub'
  const raw = window.localStorage.getItem(STORAGE_KEY)
  return VALID.includes(raw as ExportFormat) ? (raw as ExportFormat) : 'epub'
}

let current: ExportFormat = readStored()
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function getExportFormat(): ExportFormat {
  return current
}

export function setExportFormat(next: ExportFormat): void {
  if (!VALID.includes(next)) return
  current = next
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(STORAGE_KEY, next)
  }
  emit()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useExportFormat(): ExportFormat {
  return useSyncExternalStore(subscribe, getExportFormat, () => 'epub')
}

export function formatLabel(fmt: ExportFormat): string {
  switch (fmt) {
    case 'pdf':
      return 'PDF'
    case 'both':
      return 'EPUB + PDF'
    default:
      return 'EPUB'
  }
}
