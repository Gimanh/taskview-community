export type RateLimitRulesSpecRequest = {
    method?: string;
    path?: string;
    body?: unknown;
    /** null: the request has no address of its own, as behind a closed socket */
    ip?: string | null;
    socketAddress?: string | null;
    /** false: the request did not get as far as the middleware that identifies the caller */
    identified?: boolean;
    tokenId?: number;
    userId?: number;
    sessionActive?: boolean;
};
