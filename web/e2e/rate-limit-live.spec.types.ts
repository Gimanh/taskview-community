import type { APIRequestContext } from '@playwright/test'

export type RateLimitLiveCaller = {
  /** Authorization of the caller and the client address this run goes by */
  headers: Record<string, string>
}

export type RateLimitLiveAnswer = {
  status: number
  remaining: number
}

export type RateLimitLiveTokenArgs = {
  request: APIRequestContext
  /** the account the token is made for: all the tokens of one account share a limit */
  owner: { login: string; password: string }
}
