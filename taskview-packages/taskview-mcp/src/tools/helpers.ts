import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { isAxiosError } from 'axios'

/**
 * Every tool declares all three hints explicitly. ChatGPT refuses to list an
 * app whose tools leave any of them unset, and other clients use them to decide
 * what needs confirmation. openWorldHint is false throughout: a tool only ever
 * touches the user's own TaskView instance — the one exception reaches out to
 * an email address that may belong to someone outside it.
 */
export const toolAnnotations = {
  readOnly: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  write: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  destructive: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  writeExternal: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
} as const satisfies Record<string, ToolAnnotations>

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

export function inclusiveRangeEnd(to: string): string {
  return DATE_ONLY.test(to) ? `${to}T23:59:59.999Z` : to
}

export function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] }
}

const API_REASON_MAX_LENGTH = 300

function structuredReason(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('message' in data) || typeof data.message !== 'string') return null
  const code = 'code' in data && typeof data.code === 'string' ? `${data.code} - ` : ''
  return `${code}${data.message}`
}

function apiReason(e: unknown): string | null {
  if (!isAxiosError(e)) return null
  const data = e.response?.data
  const reason = (typeof data === 'string' ? data : structuredReason(data))?.trim()
  if (!reason || reason.startsWith('<')) return null
  return reason.slice(0, API_REASON_MAX_LENGTH)
}

export function err(e: unknown) {
  const reason = apiReason(e)
  const message = e instanceof Error ? e.message : String(e)
  const msg = reason ? `${message}: ${reason}` : message
  return { content: [{ type: 'text' as const, text: `Error: ${msg}` }], isError: true as const }
}
