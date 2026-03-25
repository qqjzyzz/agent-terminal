/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  readonly VITE_AUTH_MODE?: string
  readonly VITE_DEV_USER?: string
  readonly VITE_DEV_ACCESS_TOKEN?: string
  readonly VITE_SSE_USER_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
