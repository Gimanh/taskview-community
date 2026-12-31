import type { NextFunction, Request, Response } from 'express'
import { resolveOrganizationId } from '../organization-id'
import { ORG_ALL_ROLES, type OrgRole } from '../types'

export const IsOrgMember = async (req: Request, res: Response, next: NextFunction) => {
  const resolved = resolveOrganizationId({ req, paramName: 'orgId' })
  if (!resolved.ok || !resolved.organizationId) return res.status(400).end()
  const orgId = resolved.organizationId

  const member = await req.appUser.organizationManager.getCurrentUserMember(orgId)

  if (!member || !ORG_ALL_ROLES.includes(member.role as OrgRole)) return res.status(403).end()

  next()
}
