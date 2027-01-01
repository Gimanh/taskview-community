import { CalendarFeedRateLimitCaller } from '../../tv-modules/calendar-feed/middlewares/CalendarFeedRateLimitCaller';
import { CALENDAR_FEED_ICS_PATH } from '../../tv-modules/calendar-feed/types';
import { RateLimitRules } from './RateLimitRules';
import type { RateLimitRouteRule } from './rate-limit.types';

// The limits of particular routes; an edition adds its own with RateLimitRoutes.add. Paths are written in lower case
export const RATE_LIMIT_ROUTE_RULES: RateLimitRouteRule[] = [
    {
        // a calendar app has no session: its requests count against the account of the link, not its address
        methods: ['GET', 'HEAD'],
        prefix: CALENDAR_FEED_ICS_PATH,
        scope: 'feed',
        counts: 'instead',
        keyOf: CalendarFeedRateLimitCaller.keyOf,
    },
    {
        // anyone could make the server mail any address, and the reputation of its mail sender would pay for it
        methods: ['POST'],
        paths: ['/module/auth/registration', '/module/auth/send-login-code', '/module/auth/email/recovery'],
        scope: 'email',
        counts: 'also',
        keyOf: ({ req }) => RateLimitRules.addressOf(req),
    },
];
