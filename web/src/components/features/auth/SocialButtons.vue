<template>
  <div class="space-y-3">
    <UButton
      v-if="providers.includes('google')"
      :label="t('auth.continueWithGoogle')"
      icon="i-lucide-chrome"
      color="neutral"
      variant="outline"
      block
      :loading="isLoading === 'google'"
      :disabled="isLoading !== null"
      @click="handleLogin('google')"
    />
    <UButton
      v-if="providers.includes('github')"
      :label="t('auth.continueWithGithub')"
      icon="i-lucide-github"
      color="neutral"
      variant="outline"
      block
      :loading="isLoading === 'github'"
      :disabled="isLoading !== null"
      @click="handleLogin('github')"
    />
    <UButton
      v-if="providers.includes('apple')"
      :label="t('auth.continueWithApple')"
      icon="i-lucide-apple"
      color="neutral"
      variant="outline"
      block
      :loading="isLoading === 'apple'"
      :disabled="isLoading !== null"
      @click="handleLogin('apple')"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Capacitor } from '@capacitor/core'
import { Browser } from '@capacitor/browser'
import { useAdditionalServer } from '@/composables/useAdditionalServer'
import { startLoginHandoff } from './login-handoff'

type Provider = 'google' | 'github' | 'apple'

defineProps<{
  providers: string[]
}>()

const { t } = useI18n()

const isLoading = ref<Provider | null>(null)

async function handleLogin(provider: Provider) {
  isLoading.value = provider

  setTimeout(() => {
    isLoading.value = null
  }, 2000)

  const { mainServer } = await useAdditionalServer()

  const platform = Capacitor.isNativePlatform() ? 'mobile' : 'web'
  const challenge = await startLoginHandoff()
  const url = `${mainServer.value}/module/auth/provider/${provider}?platform=${platform}&challenge=${challenge}`

  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url })
  } else {
    window.location.href = url
  }
}
</script>
