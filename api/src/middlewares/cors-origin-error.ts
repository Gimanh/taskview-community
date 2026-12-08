export class CorsOriginError extends Error {
    readonly status = 403;

    constructor(origin: string) {
        super(`Origin ${origin} is not allowed. Add it to CORS_ALLOWED_ORIGINS (comma-separated) and restart the API.`);
        this.name = 'CorsOriginError';
    }
}
