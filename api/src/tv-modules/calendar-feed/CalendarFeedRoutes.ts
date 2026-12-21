import { Router } from 'express'
import type { Routable } from '../../types/routable.type'
import { RejectApiTokenAuth } from '../api-tokens/middlewares/RejectApiTokenAuth'
import { IsLoggedIn } from '../auth/middlewares/is-logged-in'
import { CalendarFeedController } from './CalendarFeedController'
import { CalendarFeedNoStore } from './middlewares/CalendarFeedNoStore'

export default class CalendarFeedRoutes implements Routable {
  private readonly router: ReturnType<typeof Router>
  private readonly controller: CalendarFeedController

  constructor() {
    this.router = Router()
    this.controller = new CalendarFeedController()
    this.initRoutes()
  }

  getRouter() {
    return this.router
  }

  initRoutes() {
    this.router.get('', [CalendarFeedNoStore.handler, IsLoggedIn, RejectApiTokenAuth], this.controller.fetch)
    this.router.post('', [CalendarFeedNoStore.handler, IsLoggedIn, RejectApiTokenAuth], this.controller.create)
    this.router.patch('', [CalendarFeedNoStore.handler, IsLoggedIn, RejectApiTokenAuth], this.controller.update)
    this.router.delete('', [CalendarFeedNoStore.handler, IsLoggedIn, RejectApiTokenAuth], this.controller.turnOff)
    this.router.post('/regenerate', [CalendarFeedNoStore.handler, IsLoggedIn, RejectApiTokenAuth], this.controller.regenerate)
    this.router.get('/ics/:file', this.controller.ics)
  }
}
