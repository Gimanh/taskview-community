import axios from 'axios';

// Every request to a git provider: a stalled provider cannot hold a runner or a lease, and no answer is read beyond 20 MB
export const PROVIDER_TIMEOUT_MS = 20_000;
const PROVIDER_MAX_CONTENT_BYTES = 20 * 1024 * 1024;

export const providerHttp = axios.create({
    timeout: PROVIDER_TIMEOUT_MS,
    maxContentLength: PROVIDER_MAX_CONTENT_BYTES,
    maxBodyLength: PROVIDER_MAX_CONTENT_BYTES,
});
