import type { Page } from '@playwright/test'

export type HandoffBinding = {
  verifier: string
  challenge: string
}

export type HandedOverCodeArgs = {
  email: string
  challenge: string
}

export type SignInByEmailCodeArgs = {
  page: Page
  email: string
}
