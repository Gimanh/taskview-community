import qs from 'qs'
import { TvApi } from 'taskview-api'
import type { App } from 'vue'
import $api from '@/helpers/axios'
import LocalStorage from '@/helpers/LocalStorage'
import { LS_KEY_MAIN_SERVER } from '@/composables/useAdditionalServer'
import { getConfiguredApiUrl } from '@/helpers/serverConfig'
import { normalizeServerUrl } from '@/helpers/serverUrl'
import { rateLimitWaitSeconds } from '@/helpers/rateLimit'
import { useRateLimitStore } from '@/stores/rate-limit.store'

let $ls: LocalStorage
const $tvApi: TvApi = new TvApi($api)

const api = {
  async install(app: App) {
    console.log('Install axios ------------')
    app.config.globalProperties.$ls = new LocalStorage({
      namespace: 'task_view',
      axios: $api,
    })
    app.config.globalProperties.$axios = $api

    $ls = app.config.globalProperties.$ls

    // A deploy-time API URL (config.js) always wins over a server saved in local storage
    const savedRaw = getConfiguredApiUrl() ? null : await $ls.getValue(LS_KEY_MAIN_SERVER)
    const savedServer = savedRaw ? (normalizeServerUrl(savedRaw) ?? savedRaw) : null
    if (savedServer) {
      $api.defaults.baseURL = savedServer
      $api.defaults.headers.common['ngrok-skip-browser-warning'] = '1'
      $tvApi.setBaseUrl(savedServer)
    }

    console.debug('Install axios')
    await $ls.checkTokenAndSetForAxios()

    // TODO move to helpers/axios.ts
    const $axios = $api
    let isRefreshing = false
    let failedQueue: { resolve: (value: unknown) => void; reject: (value: unknown) => void }[] = []

    //eslint-disable-next-line @typescript-eslint/no-explicit-any
    const processQueue = (error: any, token: string | null = null) => {
      failedQueue.forEach((prom) => {
        if (error) {
          prom.reject(error)
        } else {
          prom.resolve(token)
        }
      })
      failedQueue = []
    }

    $axios.interceptors.response.use(
      (response) => response,
      async (error) => {
        const waitSeconds = rateLimitWaitSeconds(error)
        if (waitSeconds !== null) {
          useRateLimitStore().note(waitSeconds)
          return Promise.reject(error)
        }

        const originalRequest = error.config
        const isRefreshRequest = originalRequest.url?.includes('/auth/refresh/token')
        if (isRefreshRequest) {
          $ls.invalidateTokens()
          app.config.globalProperties.$router.push('/')
          return Promise.reject(error)
        }

        if (error.response.status === 401 && !originalRequest._retry) {
          console.debug('We have 401')

          if (isRefreshing) {
            console.debug('isRefreshing token ')
            return new Promise((resolve, reject) => {
              failedQueue.push({ resolve, reject })
            })
              .then((token) => {
                console.debug('We got new token', token)
                originalRequest.headers.Authorization = `Bearer ${token}`
                return $axios(originalRequest)
              })
              .catch((err) => {
                return Promise.reject(err)
              })
          }
          originalRequest._retry = true
          isRefreshing = true
          const refreshToken = await $ls.getRefreshToken()
          const csrfToken = await $ls.getCsrfToken()
          console.log('We get refresh token')
          if (refreshToken) {
            return new Promise((resolve, reject) => {
              $axios
                .post<{
                  access: string;
                  refresh?: string;
                }>(
                  '/module/auth/refresh/token',
                  qs.stringify({ refreshToken }),
                  { headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} },
                )
                .then((data) => {
                  console.log('We got refresh data tokens', data)
                  $ls.setToken(data.data.access)
                  if (data.data.refresh) $ls.setRefreshToken(data.data.refresh)
                  $ls.checkTokenAndSetForAxios()
                  $ls.updateUserStoreByToken()
                  originalRequest.headers.Authorization = `Bearer ${data.data.access}`
                  processQueue(null, data.data.access)
                  resolve($axios(originalRequest))
                })
                .catch((err) => {
                  processQueue(err, null)
                  // a refresh refused for "too many requests" says nothing about the session: keep it
                  if (rateLimitWaitSeconds(err) === null) {
                    $ls.invalidateTokens()
                    app.config.globalProperties.$router.push('/')
                  }
                  reject(err)
                })
                .finally(() => {
                  isRefreshing = false
                })
            })
          }
        }
        return Promise.reject(error)
      },
    )
  },
}

export { $ls, $tvApi }
export default api
