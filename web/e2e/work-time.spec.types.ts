import type { Page } from '@playwright/test'

export type WorkTimeE2eSession = {
  id: number
  startedAt: string
  endedAt: string | null
  breaks: { startedAt: string; endedAt: string | null }[]
}

export type WorkTimeE2eApiArgs = {
  page: Page
  token: string
}

export type WorkTimeE2eEnableArgs = WorkTimeE2eApiArgs & {
  enabled: boolean
}
