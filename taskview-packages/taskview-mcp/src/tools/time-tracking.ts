import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { TvApi } from 'taskview-api'
import { z } from 'zod'
import { ok, err, inclusiveRangeEnd, toolAnnotations } from './helpers.js'

const RANGE_END_DESCRIPTION = 'ISO 8601 end of range (inclusive); a date without time (YYYY-MM-DD) covers that whole day in UTC'

export function registerTimeTrackingTools(server: McpServer, api: TvApi) {
  server.registerTool(
    'start_timer',
    {
      title: 'Start timer',
      annotations: toolAnnotations.write,
      description: 'Start a timer for the given task. Returns {entry, autoStoppedEntry} — autoStoppedEntry is the previous active timer that was stopped (null if there was no active timer).',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID to track time for'),
        description: z.string().optional().describe('Optional description of the work'),
      },
    },
    async (params) => {
      try {
        const result = await api.timeTracking.start({
          taskId: params.taskId,
          description: params.description,
        })
        return ok(result)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'stop_timer',
    {
      title: 'Stop timer',
      annotations: toolAnnotations.write,
      description: 'Stop the active timer (or specific entry by id) and return the closed entry.',
      inputSchema: {
        entryId: z.coerce.number().optional().describe('Specific entry ID; if omitted, stops the user\'s active timer'),
      },
    },
    async (params) => {
      try {
        const entry = await api.timeTracking.stop(params.entryId ? { entryId: params.entryId } : {})
        return ok(entry)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_active_timer',
    {
      title: 'Get active timer',
      annotations: toolAnnotations.readOnly,
      description: 'Get the user\'s currently running timer (if any).',
    },
    async () => {
      try {
        const entry = await api.timeTracking.getActive()
        return ok(entry)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'log_time',
    {
      title: 'Log time',
      annotations: toolAnnotations.write,
      description: 'Log a manual time entry retroactively (no time-period restrictions).',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID'),
        startedAt: z.string().describe('ISO 8601 start timestamp'),
        endedAt: z.string().describe('ISO 8601 end timestamp (must be after startedAt)'),
        description: z.string().optional().describe('Optional description'),
        billable: z.boolean().optional().describe('Whether the time is billable (default true)'),
      },
    },
    async (params) => {
      try {
        const entry = await api.timeTracking.createManual({
          taskId: params.taskId,
          startedAt: params.startedAt,
          endedAt: params.endedAt,
          description: params.description,
          billable: params.billable,
        })
        return ok(entry)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'list_time_entries',
    {
      title: 'List time entries',
      annotations: toolAnnotations.readOnly,
      description:
        'List time entries. Scope with goalId (one project), taskId (one task) or organizationId (every project of the organization you can see); one of them is required. Optional filters: userId, date range.',
      inputSchema: {
        organizationId: z.coerce.number().optional().describe('Organization ID: entries of all its projects you can see'),
        goalId: z.coerce.number().optional().describe('Filter by project'),
        taskId: z.coerce.number().optional().describe('Filter by task'),
        userId: z.coerce.number().optional().describe('Filter by user (requires manage_all permission)'),
        from: z.string().optional().describe('ISO 8601 start of range'),
        to: z.string().optional().describe(RANGE_END_DESCRIPTION),
        limit: z.coerce.number().optional().describe('Max entries (default 50, max 500)'),
        offset: z.coerce.number().optional().describe('Pagination offset'),
      },
    },
    async (params) => {
      if (params.goalId === undefined && params.taskId === undefined && params.organizationId === undefined) {
        return err(new Error('Pass goalId, taskId or organizationId: time entries are listed per project, task or organization'))
      }
      try {
        const entries = await api.timeTracking.fetchEntries({
          ...params,
          to: params.to === undefined ? undefined : inclusiveRangeEnd(params.to),
        })
        return ok(entries)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_time_summary',
    {
      title: 'Get time summary',
      annotations: toolAnnotations.readOnly,
      description: 'Get aggregated time summary for a task or a project (goal).',
      inputSchema: {
        scope: z.enum(['task', 'goal']).describe('Aggregation scope'),
        id: z.coerce.number().describe('Task ID (if scope=task) or goal ID (if scope=goal)'),
      },
    },
    async (params) => {
      try {
        const summary =
          params.scope === 'task'
            ? await api.timeTracking.summaryByTask(params.id)
            : await api.timeTracking.summaryByGoal(params.id)
        return ok(summary)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'update_time_entry',
    {
      title: 'Update time entry',
      annotations: toolAnnotations.write,
      description: 'Update fields of an existing time entry (cannot edit started/ended of a running timer).',
      inputSchema: {
        id: z.coerce.number().describe('Time entry ID'),
        startedAt: z.string().optional().describe('New start time (ISO 8601)'),
        endedAt: z.string().optional().describe('New end time (ISO 8601)'),
        description: z.string().optional().describe('New description'),
        billable: z.boolean().optional().describe('New billable flag'),
      },
    },
    async (params) => {
      try {
        const entry = await api.timeTracking.update(params)
        return ok(entry)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_time_report',
    {
      title: 'Get time report',
      annotations: toolAnnotations.readOnly,
      description:
        'Aggregated time report. Choose scope: by-day (daily totals), by-user (per member), by-task (per task), summary (totals + billable). Filter by org, optional projects, optional user, date range.',
      inputSchema: {
        scope: z.enum(['by-day', 'by-user', 'by-task', 'summary']).describe('Aggregation scope'),
        organizationId: z.coerce.number().describe('Organization ID'),
        from: z.string().describe('ISO 8601 start date (inclusive)'),
        to: z.string().describe(RANGE_END_DESCRIPTION),
        goalIds: z.array(z.coerce.number()).optional().describe('Limit to specific projects; if omitted — all projects user has VIEW access to'),
        userId: z.coerce.number().optional().describe('Limit to a specific user; if omitted — all visible members'),
        billable: z.boolean().optional().describe('Filter by billable flag'),
      },
    },
    async (params) => {
      try {
        const filters = {
          organizationId: params.organizationId,
          goalIds: params.goalIds,
          userId: params.userId,
          from: params.from,
          to: inclusiveRangeEnd(params.to),
          billable: params.billable,
        }
        let result: unknown
        switch (params.scope) {
          case 'by-day':   result = await api.timeTracking.reportByDay(filters); break
          case 'by-user':  result = await api.timeTracking.reportByUser(filters); break
          case 'by-task':  result = await api.timeTracking.reportByTask(filters); break
          case 'summary':  result = await api.timeTracking.reportSummary(filters); break
        }
        return ok(result)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_time_contributors',
    {
      title: 'Get time contributors',
      annotations: toolAnnotations.readOnly,
      description:
        'List users who logged time in the given projects and date range, with total seconds and entry counts. Useful for "who worked on this project last month".',
      inputSchema: {
        organizationId: z.coerce.number().describe('Organization ID'),
        from: z.string().describe('ISO 8601 start date (inclusive)'),
        to: z.string().describe(RANGE_END_DESCRIPTION),
        goalIds: z.array(z.coerce.number()).optional().describe('Limit to specific projects'),
        billable: z.boolean().optional().describe('Filter by billable flag'),
      },
    },
    async (params) => {
      try {
        const result = await api.timeTracking.reportContributors({
          organizationId: params.organizationId,
          goalIds: params.goalIds,
          from: params.from,
          to: inclusiveRangeEnd(params.to),
          billable: params.billable,
        })
        return ok(result)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'delete_time_entry',
    {
      title: 'Delete time entry',
      annotations: toolAnnotations.destructive,
      description: 'Delete a time entry (writes a record to history.time_entries before deletion).',
      inputSchema: {
        id: z.coerce.number().describe('Time entry ID'),
      },
    },
    async (params) => {
      try {
        const result = await api.timeTracking.delete(params.id)
        return ok(result)
      } catch (e) { return err(e) }
    },
  )
}
