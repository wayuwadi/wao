import type { AuthSession } from '@/api/auth'

// Only bundled builds install this object. The browser always uses its ordinary session.
declare global {
  interface Window {
    waoDesktop?: {
      open(args: {profile:string} | {email:string;password:string}): Promise<AuthSession>
      last: string
      status: string
      details(): void
    }
  }
}
export const desktopHost = () => window.waoDesktop
