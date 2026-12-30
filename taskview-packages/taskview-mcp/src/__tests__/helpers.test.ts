import { AxiosError, AxiosHeaders } from 'axios'
import { describe, it, expect } from 'vitest'
import { ok, err } from '../tools/helpers.js'
import { ts } from './setup.js'

describe('helpers', () => {
  it('ok wraps data as JSON text content', () => {
    const data = { id: 1, name: `test-${ts()}` }
    const result = ok(data)

    expect(result.content).toHaveLength(1)
    expect(result.content[0].type).toBe('text')
    expect(JSON.parse(result.content[0].text)).toEqual(data)
  })

  it('ok handles arrays', () => {
    const data = [{ id: 1 }, { id: 2 }]
    const result = ok(data)

    expect(JSON.parse(result.content[0].text)).toEqual(data)
  })

  it('ok handles null', () => {
    const result = ok(null)
    expect(JSON.parse(result.content[0].text)).toBeNull()
  })

  it('ok handles primitives', () => {
    expect(JSON.parse(ok(true).content[0].text)).toBe(true)
    expect(JSON.parse(ok(42).content[0].text)).toBe(42)
    expect(JSON.parse(ok('str').content[0].text)).toBe('str')
  })

  it('err wraps Error with message', () => {
    const msg = `Something failed ${ts()}`
    const result = err(new Error(msg))

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(`Error: ${msg}`)
  })

  it('err wraps string', () => {
    const msg = `Raw error ${ts()}`
    const result = err(msg)

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe(`Error: ${msg}`)
  })

  it('err adds the reason the API gave for a refused request', () => {
    const refused = new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 403,
      statusText: 'Forbidden',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: 'You do not have permission to kanban_can_manage',
    })

    const result = err(refused)

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Error: Request failed with status code 403: You do not have permission to kanban_can_manage')
  })

  it('err keeps the plain message when the API answered without a text reason', () => {
    const failed = new AxiosError('Request failed with status code 500', 'ERR_BAD_RESPONSE', undefined, undefined, {
      status: 500,
      statusText: 'Internal Server Error',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { response: null },
    })

    expect(err(failed).content[0].text).toBe('Error: Request failed with status code 500')
  })

  it('err adds the code and message of a JSON error answer', () => {
    const refused = new AxiosError('Request failed with status code 409', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 409,
      statusText: 'Conflict',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { code: 'already_working', message: 'you are already clocked in' },
    })

    expect(err(refused).content[0].text).toBe('Error: Request failed with status code 409: already_working - you are already clocked in')
  })

  it('err wraps unknown types', () => {
    const result = err(123)

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Error: 123')
  })
})
