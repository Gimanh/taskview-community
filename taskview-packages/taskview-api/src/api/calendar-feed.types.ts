export const CALENDAR_FEED_SCOPES = ['assigned', 'visible'] as const
export type CalendarFeedScope = (typeof CALENDAR_FEED_SCOPES)[number]

export const CALENDAR_FEED_LOCALES = ['en', 'ru', 'de', 'es', 'pt-BR'] as const
export type CalendarFeedLocale = (typeof CALENDAR_FEED_LOCALES)[number]

export type CalendarFeedState = {
    enabled: boolean
    url: string | null
    scope: CalendarFeedScope
    includeCompleted: boolean
    locale: CalendarFeedLocale
    createdAt: string | null
    lastAccessedAt: string | null
}

export type CalendarFeedArgCreate = {
    locale: CalendarFeedLocale
}

export type CalendarFeedArgUpdate = {
    scope?: CalendarFeedScope
    includeCompleted?: boolean
    locale?: CalendarFeedLocale
}
