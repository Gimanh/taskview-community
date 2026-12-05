// Where the suite runs. By default it is the docker stack of e2e/docker-compose.yml, which global-setup.ts
// starts when it is down. E2E_DEV=1 swaps it for a dev server on :5173 and a local API on :1401, to iterate
// without rebuilding images.
export const E2E_IS_DEV = process.env.E2E_DEV === '1'

export const E2E_WEB_URL = process.env.PLAYWRIGHT_BASE_URL ?? (E2E_IS_DEV ? 'http://localhost:5173' : 'http://localhost:28888')
export const E2E_API_URL = process.env.E2E_API_URL ?? (E2E_IS_DEV ? 'http://localhost:1401' : 'http://localhost:21401')

// The same application with low request limits, for rate-limit-live.spec.ts; the dev setup has none
export const E2E_LIMITED_WEB_URL = E2E_IS_DEV ? undefined : 'http://localhost:28889'
export const E2E_LIMITED_API_URL = E2E_IS_DEV ? undefined : 'http://localhost:21402'
