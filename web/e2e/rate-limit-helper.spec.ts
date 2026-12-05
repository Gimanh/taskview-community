import { test, expect } from '@playwright/test'
import { isEndpointRateLimit, isRequestLimitRefusal, isTransientRequestError, rateLimitWaitSeconds } from '../src/helpers/rateLimit'

const refusal = (headers: Record<string, unknown>) => ({ response: { status: 429, headers: { 'ratelimit-scope': 'user', ...headers } } })

test.describe('Reading a "too many requests" answer', () => {
  test('takes the wait from Retry-After, rounded up', () => {
    expect(rateLimitWaitSeconds(refusal({ 'retry-after': '30' }))).toBe(30)
    expect(rateLimitWaitSeconds(refusal({ 'retry-after': '1.2' }))).toBe(2)
  })

  test('waits 5 seconds when Retry-After is missing, zero, negative or not a number', () => {
    expect(rateLimitWaitSeconds(refusal({}))).toBe(5)
    expect(rateLimitWaitSeconds(refusal({ 'retry-after': '0' }))).toBe(5)
    expect(rateLimitWaitSeconds(refusal({ 'retry-after': '-3' }))).toBe(5)
    expect(rateLimitWaitSeconds(refusal({ 'retry-after': 'soon' }))).toBe(5)
  })

  test('never waits longer than 120 seconds', () => {
    expect(rateLimitWaitSeconds(refusal({ 'retry-after': '500' }))).toBe(120)
  })

  test('takes a 429 without the mark of the request limit for an answer of the endpoint itself', () => {
    const own = { response: { status: 429, headers: { 'retry-after': '30' } } }

    expect(rateLimitWaitSeconds(own)).toBeNull()
    expect(isRequestLimitRefusal(own)).toBe(false)
    expect(isEndpointRateLimit(own)).toBe(true)
  })

  test('takes a marked 429 for a refusal by the request limit, not for an answer of the endpoint', () => {
    expect(isRequestLimitRefusal(refusal({}))).toBe(true)
    expect(isEndpointRateLimit(refusal({}))).toBe(false)
  })

  test('is not concerned with other answers', () => {
    const marked = { response: { status: 503, headers: { 'ratelimit-scope': 'user', 'retry-after': '30' } } }

    expect(rateLimitWaitSeconds(marked)).toBeNull()
    expect(rateLimitWaitSeconds(new Error('offline'))).toBeNull()
    expect(rateLimitWaitSeconds(null)).toBeNull()
    expect(isEndpointRateLimit(marked)).toBe(false)
  })

  test('counts a failure without an answer, a 429 and a server error as ones that may pass by themselves', () => {
    expect(isTransientRequestError(new Error('offline'))).toBe(true)
    expect(isTransientRequestError({ response: { status: 429 } })).toBe(true)
    expect(isTransientRequestError({ response: { status: 502 } })).toBe(true)
    expect(isTransientRequestError({ response: { status: 403 } })).toBe(false)
    expect(isTransientRequestError({ response: { status: 404 } })).toBe(false)
  })
})
