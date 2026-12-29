<template>
  <div class="p-4">
    <div
      v-if="!hasGoalSelected"
      class="flex flex-col items-center justify-center h-64 text-muted"
    >
      <UIcon
        name="i-lucide-plug"
        class="size-12 mb-4"
      />
      <p>{{ t('integrations.selectProject') }}</p>
    </div>

    <template v-else>
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-lg font-semibold">
          {{ projectName }}
        </h2>
        <UButton
          v-if="canManageIntegrations"
          :label="t('integrations.add')"
          icon="i-lucide-plus"
          color="primary"
          variant="soft"
          @click="isAddModalOpen = true"
        />
      </div>

      <div
        v-if="loading"
        class="flex items-center justify-center h-32"
      >
        <p>{{ t('common.loading') }}</p>
      </div>

      <div
        v-else-if="integrations.length === 0"
        class="flex flex-col items-center justify-center h-64 text-muted"
      >
        <UIcon
          name="i-lucide-plug"
          class="size-12 mb-4"
        />
        <p>{{ t('integrations.empty') }}</p>
      </div>

      <div
        v-else
        class="flex flex-col gap-3"
      >
        <!-- Pending integrations (OAuth done, repo not selected) -->
        <div
          v-for="item in pendingIntegrations"
          :key="'pending-' + item.id"
          class="flex items-center justify-between p-4 border border-dashed border-primary rounded-2xl"
        >
          <div class="flex items-center gap-3">
            <UIcon
              :name="INTEGRATION_PROVIDERS[item.provider].icon"
              class="size-6"
            />
            <div>
              <p class="font-medium">
                {{ t('integrations.pendingSelectRepo') }}
              </p>
              <p class="text-sm text-muted">
                {{ integrationLabel(item) }}
              </p>
            </div>
          </div>
          <div
            v-if="canManageIntegrations"
            class="flex items-center gap-2"
          >
            <UButton
              :label="t('integrations.selectRepo')"
              color="primary"
              variant="soft"
              size="sm"
              @click="openRepoSelect(item)"
            />
            <UButton
              icon="i-lucide-trash-2"
              variant="ghost"
              color="error"
              size="xs"
              @click="handleRemove(item.id)"
            />
          </div>
        </div>

        <!-- Connected integrations -->
        <IntegrationItem
          v-for="item in connectedIntegrations"
          :key="item.id"
          :integration="item"
          :can-manage="canManageIntegrations"
          @toggle="handleToggle"
          @remove="handleRemove"
          @switch="openSwitch"
        />
      </div>
    </template>

    <AddIntegrationModal
      v-model:open="isAddModalOpen"
      :project-id="projectId"
    />

    <IntegrationSwitchToAppModal
      v-model:open="isSwitchOpen"
      :integration="switchingIntegration"
    />

    <RepoSelectModal
      v-model:open="isRepoSelectOpen"
      :repos="repos"
      :loading="reposLoading"
      :install-url="pendingInstallUrl"
      @select="handleRepoSelect"
      @refresh="refreshRepos"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useIntegrationsStore } from '@/stores/integrations.store'
import { useGoalsStore } from '@/stores/goals.store'
import { useAppRouteInfo } from '@/composables/useAppRouteInfo'
import { useGoalPermissions } from '@/composables/useGoalPermissions'
import IntegrationItem from './parts/IntegrationItem.vue'
import AddIntegrationModal from './parts/AddIntegrationModal.vue'
import RepoSelectModal from './parts/RepoSelectModal.vue'
import IntegrationSwitchToAppModal from './parts/IntegrationSwitchToAppModal.vue'
import { useIntegrationOAuthReturn } from '@/composables/useIntegrationOAuth'
import { useIntegrationCommentSyncPolling } from '@/composables/useIntegrationCommentSyncPolling'
import { INTEGRATION_PROVIDERS, integrationLabel } from '@/components/features/integrations/integrationProviders'
import type { IntegrationItem as IntegrationItemType, RepoItem } from 'taskview-api'

const { t } = useI18n()
const { projectId } = useAppRouteInfo()
const goalsStore = useGoalsStore()
const integrationsStore = useIntegrationsStore()

const { canManageIntegrations } = useGoalPermissions()
const { integrations, repos, reposLoading, githubAppInstallUrl } = storeToRefs(integrationsStore)
const loading = ref(false)
const isAddModalOpen = ref(false)
const isRepoSelectOpen = ref(false)
const selectedPendingIntegration = ref<IntegrationItemType | null>(null)
const isSwitchOpen = ref(false)
const switchingIntegration = ref<IntegrationItemType | null>(null)

const hasGoalSelected = computed(() => projectId.value > 0)

useIntegrationCommentSyncPolling(() => projectId.value)

const projectName = computed(() => {
  const goal = goalsStore.goalMap.get(projectId.value)
  return goal?.name ?? ''
})

const connectedIntegrations = computed(() =>
  integrations.value.filter((i) => i.repoFullName),
)

const pendingIntegrations = computed(() =>
  integrations.value.filter((i) => !i.repoFullName),
)

async function fetchData() {
  if (!hasGoalSelected.value) return
  loading.value = true
  try {
    await integrationsStore.fetchIntegrations(projectId.value)
  } finally {
    loading.value = false
  }
}

watch(projectId, () => {
  fetchData()
  integrationsStore.fetchConfig()
}, { immediate: true })

useIntegrationOAuthReturn({
  onConnected: async () => {
    await fetchData()
    const pending = pendingIntegrations.value[0]
    if (pending) openRepoSelect(pending)
  },
  onSwitched: fetchData,
})

function openSwitch(item: IntegrationItemType) {
  switchingIntegration.value = item
  isSwitchOpen.value = true
}

const pendingInstallUrl = computed(() =>
  selectedPendingIntegration.value?.authType === 'github_app' ? githubAppInstallUrl.value : null,
)

async function openRepoSelect(item: IntegrationItemType) {
  selectedPendingIntegration.value = item
  if (item.authType === 'github_app') integrationsStore.fetchConfig()
  await integrationsStore.fetchRepos(item.id)
  isRepoSelectOpen.value = true
}

async function refreshRepos() {
  if (!selectedPendingIntegration.value) return
  await integrationsStore.fetchRepos(selectedPendingIntegration.value.id)
}

async function handleToggle(item: IntegrationItemType) {
  await integrationsStore.toggleIntegration(item.id, !item.isActive)
}

async function handleRemove(id: number) {
  await integrationsStore.removeIntegration(id)
}

async function handleRepoSelect(repo: RepoItem) {
  if (!selectedPendingIntegration.value) return
  await integrationsStore.selectRepo(selectedPendingIntegration.value.id, repo)
  isRepoSelectOpen.value = false
  selectedPendingIntegration.value = null
}
</script>
