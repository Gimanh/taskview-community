import type { WorkTimeEditCheck, WorkTimeEditCheckArgs } from './types'

export class WorkTimeEditPolicy {
  private static readonly checks: WorkTimeEditCheck[] = []

  static register(check: WorkTimeEditCheck): void {
    WorkTimeEditPolicy.checks.push(check)
  }

  static async refusal(args: WorkTimeEditCheckArgs): Promise<string | null> {
    for (const check of WorkTimeEditPolicy.checks) {
      const reason = await check(args)
      if (reason) return reason
    }
    return null
  }
}
