import { getCentrifugoClient } from '../../core/CentrifugoClient'
import type { Dispatcher } from '../../core/Dispatcher'
import { eventBus, type AppEvents } from '../../core/EventBus'
import { getJobQueue } from '../../core/JobQueue'
import { $logger } from '../../modules/logget'
import { WorkTimeRepository } from './WorkTimeRepository'
import { WORK_TIME_AUTOSTOP_JOB, WORK_TIME_REALTIME_EVENT } from './types'

export class WorkTimeDispatcher implements Dispatcher {
  private readonly repository = new WorkTimeRepository()

  register(): void {
    eventBus.on('work-time.changed', (data) => this.publish(data))
  }

  async registerWorkers(): Promise<void> {
    const boss = getJobQueue()
    await boss.createQueue(WORK_TIME_AUTOSTOP_JOB)
    await boss.schedule(WORK_TIME_AUTOSTOP_JOB, '0 * * * *')
    await boss.work(WORK_TIME_AUTOSTOP_JOB, async () => {
      await this.runAutostop()
    })
  }

  private async runAutostop(): Promise<void> {
    const stopped = await this.repository.autoStopOverdue()
    for (const session of stopped) {
      eventBus.emit('work-time.changed', {
        organizationId: session.organizationId,
        userId: session.userId,
        sessionId: session.id,
        action: 'auto_stopped',
      })
    }
    if (stopped.length > 0) $logger.info({ count: stopped.length }, '[WorkTime] Autostop completed')
  }

  // Ids only: the client refetches its own records through REST
  private async publish(data: AppEvents['work-time.changed']): Promise<void> {
    await getCentrifugoClient().publishToUser(data.userId, WORK_TIME_REALTIME_EVENT, {
      organizationId: data.organizationId,
      sessionId: data.sessionId,
      action: data.action,
    })
  }
}
