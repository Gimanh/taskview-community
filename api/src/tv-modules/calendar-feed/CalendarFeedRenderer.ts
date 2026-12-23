import { DateTime } from 'luxon'
import { AppUser } from '../../core/AppUser'
import { GoalPermissions } from '../../types/auth.types'
import { CalendarFeedEventMapper } from './CalendarFeedEventMapper'
import { CalendarFeedIcsWriter } from './CalendarFeedIcsWriter'
import { CalendarFeedLabels } from './CalendarFeedLabels'
import { CalendarFeedRepository } from './CalendarFeedRepository'
import { CalendarFeedTokens } from './CalendarFeedTokens'
import {
  CALENDAR_FEED_MAX_EVENTS,
  CALENDAR_FEED_WINDOW_FUTURE_DAYS,
  CALENDAR_FEED_WINDOW_PAST_DAYS,
  type CalendarFeedEvent,
  type CalendarFeedEventsArgs,
  type CalendarFeedRenderArgs,
  type CalendarFeedWindow,
} from './types'

export class CalendarFeedRenderer {
  private readonly repository: CalendarFeedRepository

  constructor() {
    this.repository = new CalendarFeedRepository()
  }

  async render(args: CalendarFeedRenderArgs): Promise<string | null> {
    const tokenHash = CalendarFeedTokens.hash(args.token)
    const owner =
      args.known?.tokenHash === tokenHash ? args.known.owner : await this.repository.findOwnerByTokenHash(tokenHash)
    if (!owner) return null
    const user = await this.loadUser(owner.userId)
    if (!user) return null

    const now = new Date()
    const events = await this.events({ owner, user, now })
    const body = CalendarFeedIcsWriter.write({ events, now })
    void this.repository.touchLastAccessed({ userId: owner.userId, tokenHash })
    return body
  }

  private async loadUser(userId: number): Promise<AppUser | null> {
    const row = await new AppUser().authManager.repository.fetchUserById(userId)
    if (!row) throw new Error(`[calendar-feed] owner ${userId} of a valid feed could not be loaded`)
    if (row.block !== 0) return null
    const user = new AppUser({ id: 0, userData: { id: row.id, login: row.login, email: row.email } })
    user.setUserDataFromDb(row)
    return user
  }

  private async events(args: CalendarFeedEventsArgs): Promise<CalendarFeedEvent[]> {
    const { owner, user, now } = args
    const email = user.getUserDataFromDb()?.email
    if (!email) return []

    const accessibleGoalIds = await user.goalsManager.fetchAccessibleGoalIds({})
    const access = await user.permissionsFetcher.getAccessForGoals(accessibleGoalIds)
    const goalIds = access.goalIdsWith(GoalPermissions.COMPONENT_CAN_WATCH_CONTENT)
    if (goalIds.length === 0) return []
    const subtaskGoalIds = new Set(access.goalIdsWith(GoalPermissions.TASKS_CAN_WATCH_SUBTASKS))

    const window = CalendarFeedRenderer.windowOf(now)
    const tasks = await this.repository.fetchFeedTasks({
      goalIds,
      subtaskGoalIds: goalIds.filter((id) => subtaskGoalIds.has(id)),
      from: window.from,
      to: window.to,
      today: window.today,
      includeCompleted: owner.includeCompleted,
      assigneeEmail: owner.scope === 'assigned' ? email : null,
      limit: CALENDAR_FEED_MAX_EVENTS,
    })
    if (tasks.length === 0) return []

    const counts = await this.repository.fetchAssigneeCounts({ taskIds: tasks.map((task) => task.id), email })
    const countByTask = new Map(counts.map((item) => [item.taskId, item]))
    const assigneeGoalIds = new Set(access.goalIdsWith(GoalPermissions.TASKS_CAN_WATCH_ASSIGNED_USERS))
    const labels = CalendarFeedLabels.for(owner.locale)
    const uidHost = CalendarFeedEventMapper.uidHost()

    const events: CalendarFeedEvent[] = []
    for (const task of tasks) {
      const count = countByTask.get(task.id)
      const event = CalendarFeedEventMapper.map({
        task,
        uidHost,
        assignees: { total: count?.total ?? 0, mine: (count?.mine ?? 0) > 0 },
        canWatchAssignees: assigneeGoalIds.has(task.goalId),
        labels,
      })
      if (event) events.push(event)
    }
    return events
  }

  private static windowOf(now: Date): CalendarFeedWindow {
    const today = DateTime.fromJSDate(now, { zone: 'utc' }).startOf('day')
    return {
      today: today.toISODate() ?? '',
      from: today.minus({ days: CALENDAR_FEED_WINDOW_PAST_DAYS }).toISODate() ?? '',
      to: today.plus({ days: CALENDAR_FEED_WINDOW_FUTURE_DAYS }).toISODate() ?? '',
    }
  }
}
