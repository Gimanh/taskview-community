import type { ResolveOrganizationIdArgs, ResolvedOrganizationId } from './types'

/**
 * The organization a request is about. Middlewares check it and handlers read it from params, body or query,
 * so all the places that name one must agree: otherwise a check could pass for one organization while the
 * handler serves another.
 */
export function resolveOrganizationId(args: ResolveOrganizationIdArgs): ResolvedOrganizationId {
  const { req } = args
  const candidates = [req.params?.[args.paramName], req.body?.organizationId, req.query?.organizationId].filter(
    (value) => value !== undefined && value !== null && value !== ''
  )
  if (candidates.length === 0) return { ok: true, organizationId: null }

  const ids = candidates.map((value) => (typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN))
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) return { ok: false }
  if (new Set(ids).size > 1) return { ok: false }

  return { ok: true, organizationId: ids[0] }
}
