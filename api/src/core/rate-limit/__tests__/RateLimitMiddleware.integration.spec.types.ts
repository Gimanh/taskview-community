export type RateLimitHttpSpecHeaders = Record<string, string>;

export type RateLimitHttpSpecAccount = {
    email: string;
    /** Authorization of the session plus the address the account "comes from" */
    headers: RateLimitHttpSpecHeaders;
};

export type RateLimitHttpSpecGetArgs = {
    port?: number;
    path?: string;
    headers: RateLimitHttpSpecHeaders;
};

export type RateLimitHttpSpecRepeatArgs = RateLimitHttpSpecGetArgs & {
    times: number;
};

export type RateLimitHttpSpecSendEmailArgs = {
    path: string;
    headers: RateLimitHttpSpecHeaders;
    port?: number;
};
