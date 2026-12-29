import { Centrifuge } from 'centrifuge'
import type { PublicationContext, Subscription } from 'centrifuge'
import { $tvApi } from '@/plugins/axios'
import { useUserStore } from '@/stores/user.store'
import { parseJwt } from '@/helpers/Helper'
import type { RealtimeEvent, RealtimeHandler } from './types'
import { eventHandlers } from './handlers'
import { connectedState } from './connection'
import { useCommentsStore } from '@/stores/comments.store'

let centrifuge: Centrifuge | null = null
let subscription: Subscription | null = null
let initialized = false
let wasDisconnected = false

export function useCentrifugo() {
  async function connect() {
    if (initialized) return

    const userStore = useUserStore()
    if (!userStore.isLoggedIn) return

    try {
      const tokenResult = await $tvApi.notifications.getConnectionToken()
      if (!tokenResult?.token || !tokenResult?.url) return

      const parsed = parseJwt<{ sub: string }>(tokenResult.token)
      const userId = parsed?.sub
      if (!userId) return

      centrifuge = new Centrifuge(tokenResult.url, {
        token: tokenResult.token,
        getToken: async () => {
          const result = await $tvApi.notifications.getConnectionToken()
          return result?.token || ''
        },
      })

      centrifuge.on('connected', () => {
        connectedState.value = true
        if (wasDisconnected) useCommentsStore().refreshLoaded()
        wasDisconnected = false
      })

      centrifuge.on('disconnected', () => {
        connectedState.value = false
        wasDisconnected = true
      })

      centrifuge.on('connecting', () => {
        wasDisconnected = true
      })

      subscription = centrifuge.newSubscription(`personal:#${userId}`)
      subscription.on('publication', (ctx: PublicationContext) => {
        const data = ctx.data as RealtimeEvent
        if (!data?.event) return

        const handler = eventHandlers[data.event]
        if (handler) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (handler as RealtimeHandler<any>)(data)
        }
      })

      subscription.subscribe()
      centrifuge.connect()
      initialized = true
    } catch (err) {
      console.error('[Centrifugo] Connection failed:', err)
    }
  }

  function disconnect() {
    if (subscription) {
      subscription.unsubscribe()
      subscription = null
    }
    if (centrifuge) {
      centrifuge.disconnect()
      centrifuge = null
    }
    initialized = false
    connectedState.value = false
  }

  return { connected: connectedState, connect, disconnect }
}
