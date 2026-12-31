import type { NextFunction, Request, Response } from 'express'
import { resolveOrganizationId } from '../tv-modules/organizations/organization-id'

export const IsOrgMemberIfProvided = async (req: Request, res: Response, next: NextFunction) => {
  const resolved = resolveOrganizationId({ req, paramName: 'organizationId' })
  if (!resolved.ok) return res.status(400).end()
  const organizationId = resolved.organizationId

  if (!organizationId) return next()

  const member = await req.appUser.organizationManager.getCurrentUserMember(organizationId)

  if (!member) return res.status(403).end()

  next()
}
