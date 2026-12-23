export type CalendarFeedRateLimitHeaders = Record<string, string>;

export type CalendarFeedRateLimitAccount = {
    email: string;
    /** Authorization of the session plus the address the account "comes from" */
    headers: CalendarFeedRateLimitHeaders;
    /** path of the feed URL, /module/calendar-feed/ics/tvc_….ics */
    feedPath: string;
};

export type CalendarFeedRateLimitGetArgs = {
    port?: number;
    path: string;
    headers: CalendarFeedRateLimitHeaders;
};

export type CalendarFeedRateLimitRepeatArgs = CalendarFeedRateLimitGetArgs & {
    times: number;
};
