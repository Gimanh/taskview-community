export type RateLimitScreensE2eRefusal = {
  /** the header the API puts on a refusal by its request limit; absent on a 429 of the endpoint itself */
  scope?: string
}
