export type TasksScrollE2eProject = {
  /** where the list of all tasks of the project opens */
  url: string
  /** in the order of creation: the list shows the newest first, so the first ones are on the second page */
  taskIds: number[]
}

export type TasksScrollE2ePageRequests = {
  /** how many times the app asked for that page */
  count: () => number
}

export type TasksScrollE2eFailure = {
  /** 0: the first page of the list */
  pageIndex: number
  status: number
  headers?: Record<string, string>
}
