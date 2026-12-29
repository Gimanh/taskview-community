import { readonly, ref } from 'vue'

export const connectedState = ref(false)

export const realtimeConnected = readonly(connectedState)
