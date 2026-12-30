import { z } from 'zod'
import { ok, err, inclusiveRangeEnd, toolAnnotations } from './helpers.js'
import type { RegisterWorkTimeToolsArgs } from './work-time.types.js'

const ORGANIZATION_ID = z.coerce.number().describe('Organization ID (list_organizations); working time is recorded per organization')
const INSTANT = 'ISO 8601 timestamp with a timezone offset or Z, e.g. 2026-12-29T09:00:00+01:00'
const BREAKS = z
  .array(
    z.object({
      startedAt: z.string().describe(`Break start, ${INSTANT}`),
      endedAt: z.string().describe(`Break end, ${INSTANT}`),
    }),
  )
  .max(20)

export function registerWorkTimeTools({ server, api }: RegisterWorkTimeToolsArgs) {
  server.registerTool(
    'get_work_time_settings',
    {
      title: 'Get work time settings',
      annotations: toolAnnotations.readOnly,
      description: 'Whether working time records are turned on in the organization. Clocking in and changing entries only work while it is on; an organization admin turns it on.',
      inputSchema: { organizationId: ORGANIZATION_ID },
    },
    async (params) => {
      try {
        return ok(await api.workTime.fetchSettings({ organizationId: params.organizationId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'update_work_time_settings',
    {
      title: 'Update work time settings',
      annotations: toolAnnotations.write,
      description: 'Turn working time records on or off for the whole organization. Only an organization admin may do it. Turning it off stops every running session and break in the organization at once and refuses new records; existing records stay readable.',
      inputSchema: {
        organizationId: ORGANIZATION_ID,
        enabled: z.boolean().describe('true turns working time records on, false turns them off'),
      },
    },
    async (params) => {
      try {
        return ok(await api.workTime.updateSettings({ organizationId: params.organizationId, enabled: params.enabled }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_work_time_status',
    {
      title: 'Get work time status',
      annotations: toolAnnotations.readOnly,
      description: 'The user\'s clock in the organization: state is "off", "working" or "on_break"; session is the running working session with its breaks and worked seconds so far, or null.',
      inputSchema: { organizationId: ORGANIZATION_ID },
    },
    async (params) => {
      try {
        return ok(await api.workTime.fetchStatus({ organizationId: params.organizationId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'clock_in',
    {
      title: 'Clock in',
      annotations: toolAnnotations.write,
      description: 'Start the user\'s working session now. Fails with already_working if a session is already running. Returns the new status.',
      inputSchema: { organizationId: ORGANIZATION_ID },
    },
    async (params) => {
      try {
        return ok(await api.workTime.clockIn({ organizationId: params.organizationId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'start_work_break',
    {
      title: 'Start work break',
      annotations: toolAnnotations.write,
      description: 'Start a break in the running working session now. Fails with not_working when the user is not clocked in and already_on_break during a break.',
      inputSchema: { organizationId: ORGANIZATION_ID },
    },
    async (params) => {
      try {
        return ok(await api.workTime.startBreak({ organizationId: params.organizationId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'end_work_break',
    {
      title: 'End work break',
      annotations: toolAnnotations.write,
      description: 'End the current break now; the session keeps running. Fails with not_on_break when there is no break.',
      inputSchema: { organizationId: ORGANIZATION_ID },
    },
    async (params) => {
      try {
        return ok(await api.workTime.endBreak({ organizationId: params.organizationId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'clock_out',
    {
      title: 'Clock out',
      annotations: toolAnnotations.write,
      description: 'End the user\'s running working session now; a running break ends with it. Fails with not_working when the user is not clocked in.',
      inputSchema: { organizationId: ORGANIZATION_ID },
    },
    async (params) => {
      try {
        return ok(await api.workTime.clockOut({ organizationId: params.organizationId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'list_work_time_entries',
    {
      title: 'List work time entries',
      annotations: toolAnnotations.readOnly,
      description: 'The user\'s own working time entries that overlap a period, at most 62 days, with breaks, breakSeconds and workedSeconds. Readable even while working time records are off.',
      inputSchema: {
        organizationId: ORGANIZATION_ID,
        from: z.string().describe(`Start of the period, ${INSTANT}`),
        to: z.string().describe('End of the period, ISO 8601; a date without time (YYYY-MM-DD) covers that whole day in UTC'),
      },
    },
    async (params) => {
      try {
        return ok(await api.workTime.fetchSessions({ organizationId: params.organizationId, from: params.from, to: inclusiveRangeEnd(params.to) }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'create_work_time_entry',
    {
      title: 'Create work time entry',
      annotations: toolAnnotations.write,
      description: 'Add a finished working time entry after the fact, e.g. a day the user forgot to clock. Rules: it ends after it starts, is at most 24 hours long, is not in the future and does not overlap another entry; breaks lie inside it and do not overlap each other.',
      inputSchema: {
        organizationId: ORGANIZATION_ID,
        startedAt: z.string().describe(`Start, ${INSTANT}`),
        endedAt: z.string().describe(`End, ${INSTANT}`),
        note: z.string().max(500).optional().describe('Optional note, up to 500 characters'),
        breaks: BREAKS.optional().describe('Breaks inside the entry'),
      },
    },
    async (params) => {
      try {
        return ok(await api.workTime.createSession({
          organizationId: params.organizationId,
          startedAt: params.startedAt,
          endedAt: params.endedAt,
          note: params.note,
          breaks: params.breaks,
        }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'update_work_time_entry',
    {
      title: 'Update work time entry',
      annotations: toolAnnotations.write,
      description: 'Change a working time entry. Send only the fields to change; breaks, when sent, replace all breaks of the entry. For the running session only startedAt and note can change. The same rules as create_work_time_entry apply.',
      inputSchema: {
        organizationId: ORGANIZATION_ID,
        sessionId: z.coerce.number().describe('Entry ID from list_work_time_entries'),
        startedAt: z.string().optional().describe(`New start, ${INSTANT}`),
        endedAt: z.string().optional().describe(`New end, ${INSTANT}`),
        note: z.string().max(500).nullable().optional().describe('New note; null clears it'),
        breaks: BREAKS.optional().describe('The full new list of breaks; an empty list removes them all'),
      },
    },
    async (params) => {
      try {
        return ok(await api.workTime.updateSession({
          organizationId: params.organizationId,
          sessionId: params.sessionId,
          startedAt: params.startedAt,
          endedAt: params.endedAt,
          note: params.note,
          breaks: params.breaks,
        }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'delete_work_time_entry',
    {
      title: 'Delete work time entry',
      annotations: toolAnnotations.destructive,
      description: 'Delete a working time entry with its breaks. Cannot be undone.',
      inputSchema: {
        organizationId: ORGANIZATION_ID,
        sessionId: z.coerce.number().describe('Entry ID from list_work_time_entries'),
      },
    },
    async (params) => {
      try {
        return ok(await api.workTime.deleteSession({ organizationId: params.organizationId, sessionId: params.sessionId }))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_work_time_month',
    {
      title: 'Get work time month',
      annotations: toolAnnotations.readOnly,
      description: 'The user\'s worked time in one month: totals and one row per day. An entry counts on the day it started in the given timezone.',
      inputSchema: {
        organizationId: ORGANIZATION_ID,
        month: z.string().regex(/^\d{4}-\d{2}$/).describe('Month as YYYY-MM'),
        timezone: z.string().optional().describe('The user\'s IANA timezone, e.g. Europe/Berlin; days are counted in it (default UTC)'),
      },
    },
    async (params) => {
      try {
        return ok(await api.workTime.fetchMonth({ organizationId: params.organizationId, month: params.month, timezone: params.timezone ?? 'UTC' }))
      } catch (e) { return err(e) }
    },
  )
}
