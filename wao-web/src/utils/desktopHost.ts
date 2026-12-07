import type { AuthSession } from '@/api/auth'

// Only bundled builds install this object. The browser always uses its ordinary session.
declare global {
  interface Window {
    waoDesktop?: {
      open(args: { profile: string } | {
        email: string
        password?: string
        saved?: boolean
        remember?: boolean
        auto?: boolean
      }): Promise<AuthSession>
      savedLogin?: {
        hint(): Promise<{ email: string; auto: boolean } | null>
        forget(): Promise<void>
        notice: string
      }
      taskRecord(account: string, key: string, value?: string): Promise<string | null>
      last: string
      status: string
      details(): void
      update: { phase: string; version: string; notes: string; message: string }
      restartUpdate(): Promise<void>
      bindUpdateGuard(save?: () => Promise<boolean>): void
    }
  }
}
export const desktopHost = () => window.waoDesktop
