import type { NextFunction, Request, Response } from 'express'
import { resolveOrganizationId } from '../organization-id'
import { OrgRoles } from '../types'

export const IsOrgOwner = async (req: Request, res: Response, next: NextFunction) => {
  const resolved = resolveOrganizationId({ req, paramName: 'orgId' })
  if (!resolved.ok || !resolved.organizationId) return res.status(400).end()
  const orgId = resolved.organizationId

  const member = await req.appUser.organizationManager.getCurrentUserMember(orgId)

  if (!member || member.role !== OrgRoles.OWNER) return res.status(403).end()

  next()
}
