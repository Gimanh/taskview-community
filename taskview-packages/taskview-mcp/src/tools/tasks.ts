import { ALL_TASKS_LIST_ID } from 'taskview-api'
import { z } from 'zod'
import { ok, err, toolAnnotations } from './helpers.js'
import type { RegisterTasksToolsArgs } from './tasks.types.js'
import type { TaskUrlSource } from './task-url.types.js'

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/

// A date is a plain calendar day; the time of day is a separate field, kept in UTC
const taskDate = (what: string) =>
  z.string().regex(DAY_PATTERN, 'Use YYYY-MM-DD; the time of day goes in startTime / endTime').optional().nullable()
    .describe(`${what}, YYYY-MM-DD. Null clears it. A time of day is not part of it: use startTime / endTime`)

const taskTime = (what: string, dateField: string) =>
  z.string().regex(TIME_PATTERN, 'Use HH:MM in 24-hour UTC, e.g. "14:30"').optional().nullable()
    .describe(`${what} in UTC, HH:MM (24-hour), e.g. "14:30". Convert from the user's timezone first. Needs ${dateField}. Null clears it and makes the task all-day`)

const taskSchedule = {
  startDate: taskDate('Start date'),
  endDate: taskDate('End/due date'),
  startTime: taskTime('Start time of day', 'startDate'),
  endTime: taskTime('End/due time of day', 'endDate'),
}

export function registerTasksTools({ server, api, taskUrls }: RegisterTasksToolsArgs) {
  const withUrl = async <T extends TaskUrlSource>(task: T) => (taskUrls ? taskUrls.withUrl(task) : task)

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      annotations: toolAnnotations.readOnly,
      description: 'List tasks for a specific project (goal). Returns paginated results.',
      inputSchema: {
        goalId: z.coerce.number().describe('Project (goal) ID'),
        componentId: z.coerce.number().optional().describe('List (component) ID to filter by'),
        page: z.coerce.number().optional().default(0).describe('Page number (0-based, default: 0)'),
        status: z.enum(['open', 'completed', 'all']).optional()
          .describe('Which tasks: "open" (default), "completed" (only completed) or "all" (open and completed)'),
        showCompleted: z.boolean().optional()
          .describe('Deprecated, use status. true returns only completed tasks, like status "completed"'),
        searchText: z.string().optional()
          .describe('Search text to filter tasks. A task is also returned when a subtask matches; see matchedSubtaskIds'),
        sortBy: z.enum(['date', 'priority']).optional().default('date')
          .describe('Sort field: "date" (creation order) or "priority"'),
        descending: z.boolean().optional().default(false)
          .describe('Sort descending: newest first for date, highest priority first for priority'),
      },
    },
    async ({ goalId, componentId, page, status, showCompleted, searchText, sortBy, descending }) => {
      const resolved = status ?? (showCompleted ? 'completed' : 'open')
      try {
        const tasks = await api.tasks.fetch({
          goalId,
          componentId: componentId ?? ALL_TASKS_LIST_ID,
          page: page ?? 0,
          showCompleted: resolved === 'completed' ? 1 : 0,
          ...(resolved === 'all' ? { ignoreCompleted: true } : {}),
          firstNew: descending ? 1 : 0,
          sortBy: sortBy ?? 'date',
          searchText,
        })
        return ok(tasks)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_task',
    {
      title: 'Get task',
      annotations: toolAnnotations.readOnly,
      description: 'Get a single task by its ID with full details. The result carries "url", the link to open the task in the TaskView web app',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID'),
      },
    },
    async ({ taskId }) => {
      try {
        const task = await api.tasks.fetchTaskById(taskId)
        if (!task) return err('Task not found')
        return ok(await withUrl(task))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'create_task',
    {
      title: 'Create task',
      annotations: toolAnnotations.write,
      description: 'Create a new task in a project, optionally with dates and times of day. The result carries "url", the link to open the task in the TaskView web app',
      inputSchema: {
        goalId: z.coerce.number().describe('Project (goal) ID'),
        description: z.string().describe('Task title/description'),
        goalListId: z.coerce.number().optional().nullable().describe('List ID within the project'),
        note: z.string().optional().nullable().describe('Task note, separate from the description (the title). Stored and rendered as HTML: wrap paragraphs in <p>, lists in <ul>/<ol>; plain newlines collapse'),
        priorityId: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional()
          .describe('Priority: 1=low, 2=medium, 3=high'),
        ...taskSchedule,
        parentId: z.coerce.number().optional().nullable().describe('Parent task ID (for subtasks)'),
        statusId: z.coerce.number().optional().nullable().describe('Kanban column status ID'),
      },
    },
    async (params) => {
      try {
        const task = await api.tasks.createTask(params)
        return ok(task ? await withUrl(task) : task)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'update_task',
    {
      title: 'Update task',
      annotations: toolAnnotations.write,
      description: 'Update an existing task (description, status, priority, dates and times of day, cost, etc.). The result carries "url", the link to open the task in the TaskView web app',
      inputSchema: {
        id: z.coerce.number().describe('Task ID to update'),
        description: z.string().optional().describe('New task description'),
        complete: z.boolean().optional().describe('Mark task as complete/incomplete'),
        note: z.string().optional().describe('Task note, separate from the description (the title). Stored and rendered as HTML: wrap paragraphs in <p>, lists in <ul>/<ol>; plain newlines collapse. Replaces the whole note - read the current one with get_task first when appending'),
        priorityId: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional()
          .describe('Priority: 1=low, 2=medium, 3=high'),
        goalListId: z.coerce.number().optional().nullable().describe('Move to a different list of the same project. Lists of other projects are rejected; moving a task between projects is done in the app'),
        ...taskSchedule,
        statusId: z.coerce.number().optional().nullable().describe('Kanban column status ID'),
        amount: z.coerce.string().optional().nullable()
          .describe('Cost/value of the task (decimal as string, e.g. "1500.00"). Pass null to clear.'),
        transactionType: z.union([z.literal(1), z.literal(0)]).optional().nullable()
          .describe('Cost type: 1=income, 0=expense, null=none'),
      },
    },
    async (params) => {
      try {
        const result = await api.tasks.updateTask(params)
        if (!result) return err('Task not found or update failed')
        return ok(await withUrl(result))
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'delete_task',
    {
      title: 'Delete task',
      annotations: toolAnnotations.destructive,
      description: 'Delete a task',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID to delete'),
      },
    },
    async ({ taskId }) => {
      try {
        const result = await api.tasks.deleteTask(taskId)
        return ok(result)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'toggle_task_assignees',
    {
      title: 'Toggle task assignees',
      annotations: toolAnnotations.write,
      description: 'Assign or unassign users to/from a task',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID'),
        userIds: z.array(z.coerce.number()).describe('User IDs to toggle'),
      },
    },
    async (params) => {
      try {
        const result = await api.tasks.toggleTasksAssignee(params)
        return ok(result)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'get_task_history',
    {
      title: 'Get task history',
      annotations: toolAnnotations.readOnly,
      description: 'Get the change history of a task',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID'),
      },
    },
    async ({ taskId }) => {
      try {
        const history = await api.tasks.fetchTaskHistory(taskId)
        return ok(history)
      } catch (e) { return err(e) }
    },
  )

  server.registerTool(
    'restore_task_from_history',
    {
      title: 'Restore task from history',
      annotations: toolAnnotations.destructive,
      description: 'Restore a task to a previous state from its history',
      inputSchema: {
        taskId: z.coerce.number().describe('Task ID'),
        historyId: z.coerce.number().describe('History entry ID to restore from'),
      },
    },
    async ({ taskId, historyId }) => {
      try {
        const result = await api.tasks.recoveryTaskHistory(historyId, taskId)
        return ok(result)
      } catch (e) { return err(e) }
    },
  )
}
