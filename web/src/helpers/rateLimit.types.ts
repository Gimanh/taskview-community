export type RateLimitedError = {
  response?: {
    status?: number
    headers?: Record<string, unknown>
  }
}
