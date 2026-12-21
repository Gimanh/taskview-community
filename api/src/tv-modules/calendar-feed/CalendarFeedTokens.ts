import { randomBytes } from 'crypto'
import { ArkErrors } from 'arktype'
import { decrypt, encrypt, safeEqual } from '../../utils/crypto'
import { sha256Hex } from '../oauth/oauth.utils'
import {
  CALENDAR_FEED_ENCRYPTION_KEY_PATTERN,
  CALENDAR_FEED_FILE_SUFFIX,
  CALENDAR_FEED_TOKEN_BYTES,
  CALENDAR_FEED_TOKEN_PATTERN,
  CALENDAR_FEED_TOKEN_PREFIX,
  CalendarFeedFileArkType,
  type CalendarFeedRevealArgs,
} from './types'

export class CalendarFeedTokens {
  static usable(): boolean {
    const key = process.env.ENCRYPTION_KEY
    return typeof key === 'string' && CALENDAR_FEED_ENCRYPTION_KEY_PATTERN.test(key)
  }

  static generate(): string {
    return CALENDAR_FEED_TOKEN_PREFIX + randomBytes(CALENDAR_FEED_TOKEN_BYTES).toString('hex')
  }

  static hash(token: string): string {
    return sha256Hex(token)
  }

  static seal(token: string): string {
    return encrypt(token)
  }

  static reveal(args: CalendarFeedRevealArgs): string | null {
    if (!CalendarFeedTokens.usable()) return null
    let token: string
    try {
      token = decrypt(args.encrypted)
    } catch {
      return null
    }
    if (!CALENDAR_FEED_TOKEN_PATTERN.test(token)) return null
    return safeEqual(CalendarFeedTokens.hash(token), args.hash) ? token : null
  }

  static fromFile(file: string): string | null {
    const input = CalendarFeedFileArkType({ file })
    if (input instanceof ArkErrors) return null
    return input.file.slice(0, -CALENDAR_FEED_FILE_SUFFIX.length)
  }
}
