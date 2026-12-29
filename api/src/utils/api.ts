import { $logger } from '../modules/logget';

export function toResponse<T>(data: T) {
    return { response: data };
}

// A failed database query carries its SQL parameters in the message: only its name and Postgres codes are logged
export function logError(err: any) {
    const query = typeof err?.query === 'string' || Array.isArray(err?.params);
    if (query) {
        $logger.error({ errorName: err?.name, code: err?.cause?.code, constraint: err?.cause?.constraint }, 'Database query failed');
        return;
    }
    $logger.error({ errorStack: err?.stack, errorMessage: err?.message }, 'Error');
}
