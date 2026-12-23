import { CALENDAR_FEED_LOCALES, type CalendarFeedLocale } from 'taskview-api'
import type { CalendarFeedProvider } from './calendarFeed.helpers.types'

export const CALENDAR_FEED_PROVIDER_URLS: Record<Exclude<CalendarFeedProvider, 'apple'>, string> = {
  google: 'https://calendar.google.com/calendar/u/0/r/settings/addbyurl',
  outlook: 'https://outlook.office.com/calendar/',
}

const MASK_TAIL_LENGTH = 4
const FEED_FILE_SUFFIX = '.ics'

export function maskFeedUrl(url: string): string {
  const suffix = url.toLowerCase().endsWith(FEED_FILE_SUFFIX) ? url.slice(-FEED_FILE_SUFFIX.length) : ''
  const tail = url.slice(0, url.length - suffix.length).slice(-MASK_TAIL_LENGTH) + suffix
  try {
    return `${new URL(url).host}…${tail}`
  } catch {
    return `…${tail}`
  }
}

export function webcalUrl(url: string): string {
  return url.replace(/^https?:\/\//i, 'webcal://')
}

function isPrivateIpv4(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!match) return false
  const [a, b] = [Number(match[1]), Number(match[2])]
  return a === 127
    || a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
    || a === 0
}

function isPrivateIpv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (!bare.includes(':')) return false
  return bare === '::1' || bare === '::' || bare.startsWith('fc') || bare.startsWith('fd') || bare.startsWith('fe80')
}

export function isPrivateFeedHost(hostOrUrl: string): boolean {
  let host = hostOrUrl.trim()
  try {
    host = new URL(host.includes('://') ? host : `http://${host}`).hostname
  } catch {
    return false
  }
  host = host.toLowerCase().replace(/\.$/, '')
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return true
  return !host.includes('.') && !host.includes(':')
}

export function toFeedLocale(locale: string): CalendarFeedLocale {
  const match = CALENDAR_FEED_LOCALES.find((item) => item.toLowerCase() === locale.toLowerCase())
  return match ?? 'en'
}
