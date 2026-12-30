import { WorkTimeCalendar } from './WorkTimeCalendar'
import { WorkTimePresenter } from './WorkTimePresenter'
import type { WorkTimeCsvArgs, WorkTimeCsvCell, WorkTimeCsvFile } from './types'

export class WorkTimeCsv {
  private static readonly HEADER = ['Date', 'Start', 'End', 'Break minutes', 'Worked minutes', 'Worked hours', 'Source', 'Note']

  static build(args: WorkTimeCsvArgs): WorkTimeCsvFile {
    const rows: WorkTimeCsvCell[][] = [WorkTimeCsv.HEADER]
    const items = [...args.items].sort((a, b) => a.session.startedAt.getTime() - b.session.startedAt.getTime())
    for (const item of items) {
      const presented = WorkTimePresenter.session({ item, now: args.now })
      const { session } = item
      rows.push([
        WorkTimeCalendar.day({ date: session.startedAt, timezone: args.timezone }),
        WorkTimeCalendar.time({ date: session.startedAt, timezone: args.timezone }),
        session.endedAt ? WorkTimeCalendar.time({ date: session.endedAt, timezone: args.timezone }) : null,
        Math.round(presented.breakSeconds / 60),
        Math.round(presented.workedSeconds / 60),
        (presented.workedSeconds / 3600).toFixed(2),
        session.source,
        session.note,
      ])
    }
    const content = `${rows.map((row) => row.map(WorkTimeCsv.cell).join(',')).join('\r\n')}\r\n`
    return { name: `work-time-${args.month}.csv`, content }
  }

  // A cell a spreadsheet would run as a formula is kept as plain text
  private static cell(value: WorkTimeCsvCell): string {
    if (value === null) return ''
    const text = String(value)
    const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
}
