import type { IntegrationsProviderErrorArgs, IntegrationsProviderErrorKind } from './types';

// A provider request that failed, reduced to what the callers act on. It never carries the response body
export class IntegrationsProviderError extends Error {
    private static readonly SECONDARY_RATE_LIMIT = /secondary rate limit/i;
    private static readonly MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;

    readonly kind: IntegrationsProviderErrorKind;
    readonly status: number | null;
    readonly retryAfterSeconds: number | null;

    constructor(args: IntegrationsProviderErrorArgs) {
        super(`provider request failed: ${args.kind}${args.status ? ` (${args.status})` : ''}`);
        this.kind = args.kind;
        this.status = args.status;
        this.retryAfterSeconds = args.retryAfterSeconds;
    }

    get retryable(): boolean {
        return this.kind === 'rate_limited' || this.kind === 'provider_error';
    }

    static from(error: unknown): IntegrationsProviderError {
        if (error instanceof IntegrationsProviderError) return error;
        const response = (error as { response?: { status?: number; headers?: Record<string, unknown>; data?: unknown } })?.response;
        const status = typeof response?.status === 'number' ? response.status : null;
        if (status === null) return new IntegrationsProviderError({ kind: 'provider_error', status: null, retryAfterSeconds: null });

        const headers = response?.headers ?? {};
        const retryAfterSeconds = IntegrationsProviderError.retryAfter(headers);
        const rateLimited =
            status === 429 ||
            (status === 403 &&
                (String(headers['x-ratelimit-remaining'] ?? '') === '0' ||
                    headers['retry-after'] !== undefined ||
                    IntegrationsProviderError.SECONDARY_RATE_LIMIT.test(IntegrationsProviderError.messageOf(response?.data))));
        const kind: IntegrationsProviderErrorKind = rateLimited
            ? 'rate_limited'
            : status === 401 || status === 403
              ? 'no_access'
              : status === 404 || status === 410
                ? 'not_found'
                : status === 413
                  ? 'too_long'
                  : status === 422
                    ? 'invalid'
                    : 'provider_error';
        return new IntegrationsProviderError({ kind, status, retryAfterSeconds });
    }

    private static retryAfter(headers: Record<string, unknown>): number | null {
        const retryAfter = Number(headers['retry-after']);
        if (Number.isFinite(retryAfter) && retryAfter >= 0) return Math.min(Math.ceil(retryAfter), IntegrationsProviderError.MAX_RETRY_AFTER_SECONDS);
        const reset = Number(headers['x-ratelimit-reset'] ?? headers['ratelimit-reset']);
        if (!Number.isFinite(reset) || reset <= 0) return null;
        return Math.min(Math.max(0, Math.ceil(reset - Date.now() / 1000)), IntegrationsProviderError.MAX_RETRY_AFTER_SECONDS);
    }

    private static messageOf(data: unknown): string {
        if (typeof data === 'string') return data.slice(0, 500);
        const message = (data as { message?: unknown })?.message;
        return typeof message === 'string' ? message.slice(0, 500) : '';
    }
}
