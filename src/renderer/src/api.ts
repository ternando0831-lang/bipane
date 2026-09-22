import type { ExploreApi } from '@shared/types'

declare global {
  interface Window {
    explore: ExploreApi
  }
}

export const api: ExploreApi = window.explore
