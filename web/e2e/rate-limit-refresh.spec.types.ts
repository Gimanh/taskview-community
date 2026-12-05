export type RateLimitRefreshE2eAnswer = {
  status: number
  /** the mark of a refusal by the request limit; without it a 429 is an answer of the endpoint itself */
  scope?: string
}
