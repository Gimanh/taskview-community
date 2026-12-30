import { Router } from 'express'
import { RequireTokenPermission } from '../../middlewares/require-token-permission'
import { GoalPermissions } from '../../types/auth.types'
import type { Routable } from '../../types/routable.type'
import { IsLoggedIn } from '../auth/middlewares/is-logged-in'
import { IsOrgAdmin } from '../organizations/middlewares/IsOrgAdmin'
import { IsOrgMember } from '../organizations/middlewares/IsOrgMember'
import { WorkTimeController } from './WorkTimeController'

export default class WorkTimeRoutes implements Routable {
  private readonly router: ReturnType<typeof Router>
  private readonly controller: WorkTimeController

  constructor() {
    this.router = Router()
    this.controller = new WorkTimeController()
    this.initRoutes()
  }

  getRouter() {
    return this.router
  }

  initRoutes() {
    const canManageOrg = RequireTokenPermission(GoalPermissions.ORG_CAN_MANAGE)

    this.router.get('/orgs/:orgId/settings', [IsLoggedIn, IsOrgMember], this.controller.settings)
    this.router.patch('/orgs/:orgId/settings', [IsLoggedIn, IsOrgAdmin, canManageOrg], this.controller.updateSettings)
    this.router.get('/orgs/:orgId/status', [IsLoggedIn, IsOrgMember], this.controller.status)
    this.router.post('/orgs/:orgId/clock-in', [IsLoggedIn, IsOrgMember], this.controller.clockIn)
    this.router.post('/orgs/:orgId/break/start', [IsLoggedIn, IsOrgMember], this.controller.startBreak)
    this.router.post('/orgs/:orgId/break/end', [IsLoggedIn, IsOrgMember], this.controller.endBreak)
    this.router.post('/orgs/:orgId/clock-out', [IsLoggedIn, IsOrgMember], this.controller.clockOut)
    this.router.get('/orgs/:orgId/sessions', [IsLoggedIn, IsOrgMember], this.controller.sessions)
    this.router.post('/orgs/:orgId/sessions', [IsLoggedIn, IsOrgMember], this.controller.createSession)
    this.router.patch('/orgs/:orgId/sessions/:sessionId', [IsLoggedIn, IsOrgMember], this.controller.updateSession)
    this.router.delete('/orgs/:orgId/sessions/:sessionId', [IsLoggedIn, IsOrgMember], this.controller.deleteSession)
    this.router.get('/orgs/:orgId/month', [IsLoggedIn, IsOrgMember], this.controller.month)
    this.router.get('/orgs/:orgId/export.csv', [IsLoggedIn, IsOrgMember], this.controller.exportCsv)
  }

}
