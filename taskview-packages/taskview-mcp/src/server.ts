import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CreateMcpServerArgs } from './server.types.js'
import { TaskUrlBuilder } from './tools/task-url.js'
import { registerGoalsTools } from './tools/goals.js'
import { registerListsTools } from './tools/lists.js'
import { registerTasksTools } from './tools/tasks.js'
import { registerTagsTools } from './tools/tags.js'
import { registerKanbanTools } from './tools/kanban.js'
import { registerCollaborationTools } from './tools/collaboration.js'
import { registerGraphTools } from './tools/graph.js'
import { registerNotificationsTools } from './tools/notifications.js'
import { registerStartTools } from './tools/start.js'
import { registerOrganizationsTools } from './tools/organizations.js'
import { registerTimeTrackingTools } from './tools/time-tracking.js'
import { registerFilesTools } from './tools/files.js'
import { registerCommentsTools } from './tools/comments.js'
import { registerWorkTimeTools } from './tools/work-time.js'

const INSTRUCTIONS = `TaskView is a project and task management platform.

TERMINOLOGY — IMPORTANT: a "goal" is a PROJECT. The two words are interchangeable. Every tool, parameter, and ID that mentions a "goal" (e.g. goalId, list_goals, create_goal) refers to a project — "goal" is TaskView's internal name for a project. When the user talks about "projects", use the *_goal tools.

DATA MODEL (top to bottom):
- Organization — a workspace that groups projects and members.
- Project (goal) — a project, identified by goalId. Managed with list_goals / create_goal / update_goal / delete_goal.
- List (component) — a section/list inside a project, identified by componentId. Pass it to list_tasks to scope tasks to one list; omit it to see all tasks in the project.
- Task — a unit of work inside a project (and optionally inside a list). Supports subtasks, assignees, tags, priority (1=low, 2=medium, 3=high), deadlines, and dependencies.

WORKFLOW: all IDs are numeric and must be resolved first — never guess them. Map a name to its id with the matching list_* tool (project → list_goals, list → list_lists, members → list_collaborators_for_goal, kanban columns → list_kanban_columns, tags → list_tags), then pass that id to the create/update/delete tools.

list_tasks is paginated: page is 0-based, ~30 tasks per page — request the next page until one returns fewer than 30. status picks the tasks: "open" (default), "completed" or "all". Use sortBy ("date" or "priority") with descending to control ordering.

AGENDA: for "what do I have today", "what is coming up" or "what did I finish recently", call get_agenda. It returns today, upcoming, recently completed and undated tasks across every project in a single request, with the day boundary computed on the server. Do NOT answer those questions by listing projects and walking their tasks — that is many times slower and gets the day wrong for anyone outside UTC. Pass the user's IANA timezone when you know it.

TASK FIELDS: "description" is the task title (short, one line). "note" is the task body, stored as HTML - send <p>, <ul>, <ol>, <b> markup, never plain newlines. update_task replaces the note entirely, so to append read it with get_task first and send the merged HTML.

TASK SCHEDULE: startDate and endDate are calendar days (YYYY-MM-DD). To place a task at a time of day, also send startTime / endTime as HH:MM in UTC - convert from the user's timezone first. A task with both dates and both times shows as a block of that length in the calendar; with endDate alone it is an all-day deadline. A deadline with a time counts as overdue once that moment passes.

FILES: tasks and projects can have file attachments, identified by a uuid fileId. list_files shows them (pass taskId for one task, omit it for the whole project), get_file_download_url gives a 5-minute link to the bytes, attach_files_to_task / detach_file_from_task move existing files between tasks. Uploading new files is not available over MCP — ask the user to upload in the app, then attach.

COMMENTS: a task has a discussion. list_comments returns root comments with their replies; replies are one level deep. A comment body is HTML, like a note. A comment can be pinned (set_comment_pinned) and, separately, marked as a decision of the task (set_comment_decision). For "what was decided" call list_comment_decisions instead of reading the whole discussion. To mention someone, take their userId from list_comment_mentionable and use the mention markup described in add_comment. Comments need the comment permissions of the project; a project that has not granted them answers with an error.

WORKING TIME: separate from task timers. It is the user's own working day per organization - clock_in, start_work_break, end_work_break, clock_out, plus entries added or fixed afterwards. Call get_work_time_status first to see whether the user is working or on a break. All times are ISO 8601 instants; convert the user's local times with their timezone, and pass their IANA timezone to get_work_time_month. Working time records must be turned on in the organization (get_work_time_settings); an organization with them off answers with the code disabled.

TASK LINKS: to give the user a link to a task, use the "url" field returned by get_task, create_task and update_task. Never build a task URL yourself — the web app address and the route are not derivable from task fields. If "url" is missing, say the link is unavailable instead of guessing one.`

export function createMcpServer({ api, appUrl }: CreateMcpServerArgs) {
  const server = new McpServer(
    {
      name: 'taskview',
      version: '1.0.0',
    },
    { instructions: INSTRUCTIONS },
  )

  registerGoalsTools(server, api)
  registerListsTools(server, api)
  registerTasksTools({ server, api, taskUrls: new TaskUrlBuilder({ api, appUrl }) })
  registerTagsTools(server, api)
  registerKanbanTools(server, api)
  registerCollaborationTools(server, api)
  registerGraphTools(server, api)
  registerNotificationsTools(server, api)
  registerStartTools(server, api)
  registerOrganizationsTools(server, api)
  registerTimeTrackingTools(server, api)
  registerFilesTools(server, api)
  registerCommentsTools(server, api)
  registerWorkTimeTools({ server, api })

  return server
}
