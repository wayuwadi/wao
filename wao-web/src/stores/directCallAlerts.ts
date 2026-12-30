import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { DirectCallMode } from '@/api/conversations'
import type { DirectMediaState } from '@/api/directMedia'
import { useConversations } from './conversations'
import { useDirectMedia, type DirectMediaPeer } from './directMedia'
import { useSessionStore } from './session'
import { desktopHost } from '@/utils/desktopHost'
import { playNotificationSound } from '@/utils/notificationSound'

export const DIRECT_CALL_COOLDOWN_MS = 15_000
export const DIRECT_CALL_BANNER_DURATION_MS = 12_000

export interface DirectCallFloatingAlert {
  roomId: string
  callId: string
  peer: DirectMediaPeer
  mode: DirectCallMode
  startedAt: number | null
}

export function formatDirectCallAction(mode: DirectCallMode): string {
  if (mode === 'screen') return '正在共享屏幕'
  if (mode === 'video') return '正在视频通话'
  return '正在语音通话'
}

export function formatDirectCallNotification(
  peerName: string,
  mode: DirectCallMode,
): { title: string; body: string } {
  const name = peerName.trim() || '对方'
  if (mode === 'screen') {
    return { title: 'WAO · 共享屏幕', body: `${name} 正在共享屏幕，点击观看` }
  }
  if (mode === 'video') {
    return { title: 'WAO · 视频通话', body: `${name} 开启了视频通话，点击加入` }
  }
  return { title: 'WAO · 语音通话', body: `${name} 发起了语音通话，点击加入` }
}

function resolvePeerMode(participant: {
  screenOn: boolean
  cameraOn: boolean
  audioOn: boolean
}): DirectCallMode | null {
  if (participant.screenOn) return 'screen'
  if (participant.cameraOn) return 'video'
  if (participant.audioOn) return 'audio'
  return null
}

export const useDirectCallAlerts = defineStore('directCallAlerts', () => {
  const session = useSessionStore()
  const conversations = useConversations()
  const directMedia = useDirectMedia()

  const bannerAlert = ref<DirectCallFloatingAlert | null>(null)
  const notifiedCalls = new Set<string>()
  const dismissedCalls = new Set<string>()
  const lastNotifiedAtByRoom = new Map<string, number>()
  let bannerTimer: ReturnType<typeof setTimeout> | undefined
  let joinHandler: ((roomId: string, peer: DirectMediaPeer) => Promise<void> | void) | null = null
  const onChatPage = ref(false)

  function setOnChatPage(value: boolean) {
    onChatPage.value = value
    if (value) hideBanner()
  }

  function clearBannerTimer() {
    if (bannerTimer !== undefined) {
      clearTimeout(bannerTimer)
      bannerTimer = undefined
    }
  }

  function hideBanner() {
    clearBannerTimer()
    bannerAlert.value = null
  }

  function dismissBanner() {
    const current = bannerAlert.value
    if (current?.callId) dismissedCalls.add(current.callId)
    hideBanner()
  }

  function setJoinHandler(handler: ((roomId: string, peer: DirectMediaPeer) => Promise<void> | void) | null) {
    joinHandler = handler
  }

  function resolvePeerInfo(roomId: string, memberId: string): DirectMediaPeer {
    const known = directMedia.peers[roomId]
    if (known && known.memberId === memberId && known.name) return known
    const person = conversations.state.people.find(
      (p) => p.roomId === roomId && p.memberId === memberId,
    )
    if (person?.name) return { memberId, name: person.name }
    const room = conversations.state.rooms.find((r) => r.id === roomId)
    return { memberId, name: room?.title || '对方' }
  }

  function isViewingRoomInForeground(roomId: string): boolean {
    if (typeof document !== 'undefined' && (document.hidden || !document.hasFocus())) return false
    return onChatPage.value || directMedia.surfaces.includes(roomId)
  }

  function isWindowBackground(): boolean {
    if (typeof document === 'undefined') return false
    return document.hidden || !document.hasFocus()
  }

  async function joinAlert(alert?: DirectCallFloatingAlert | null) {
    const target = alert ?? bannerAlert.value
    if (!target) return
    dismissedCalls.add(target.callId)
    hideBanner()
    if (joinHandler) {
      await joinHandler(target.roomId, target.peer)
      return
    }
    await directMedia.watchPeer(target.roomId, target.peer)
  }

  function showBanner(alert: DirectCallFloatingAlert) {
    clearBannerTimer()
    bannerAlert.value = alert
    bannerTimer = setTimeout(() => {
      bannerTimer = undefined
      if (bannerAlert.value?.callId === alert.callId) {
        bannerAlert.value = null
      }
    }, DIRECT_CALL_BANNER_DURATION_MS)
  }

  function deliverBackgroundNotification(alert: DirectCallFloatingAlert) {
    const host = desktopHost()
    const { title, body } = formatDirectCallNotification(alert.peer.name, alert.mode)
    if (host?.notifyCommunication) {
      void Promise.resolve(host.notifyCommunication(alert.roomId, body)).catch(() => {
        void playNotificationSound()
      })
      return
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const notice = new Notification(title, {
          body,
          tag: `wao-direct-call:${alert.callId}`,
          silent: true,
        })
        notice.onclick = () => {
          try {
            window.focus()
          } catch {
            /* ignore focus restriction */
          }
          void joinAlert(alert)
          notice.close()
        }
        void playNotificationSound()
        return
      } catch {
        /* fallback to single sound */
      }
    }
    void playNotificationSound()
  }

  /**
   * 处理全房间 direct-media SSE `state` 变更：
   * - 绝不给自己发起或已加入的通话弹通知；
   * - 静音房（room.muted）免打扰；
   * - 按 callId 去重 + 同会话 15 秒冷却；
   * - 后台/非聚焦：系统桌面通知 + 单次提示音；前台其他页面：不抢焦可加入轻浮条（12s 自动收起）。
   */
  function processRoomStateEvent(roomId: string, state: DirectMediaState, now = Date.now()) {
    const me = session.userId
    if (!me || !roomId) return

    const peerParticipant = state.participants.find(
      (p) => p.memberId && p.memberId !== me && (p.cameraOn || p.screenOn || p.audioOn),
    )
    if (!peerParticipant) {
      if (bannerAlert.value?.roomId === roomId) hideBanner()
      return
    }

    const mode = resolvePeerMode(peerParticipant)
    if (!mode) {
      if (bannerAlert.value?.roomId === roomId) hideBanner()
      return
    }

    // 自己正在该房通话/观看（含本地或其他设备）时绝不弹打扰通知。
    const selfAlreadyInCall =
      (directMedia.isActiveRoom(roomId) && (directMedia.hasLocalActiveMedia || directMedia.watching)) ||
      state.participants.some(
        (p) => p.memberId === me && (p.cameraOn || p.screenOn || p.audioOn || p.watching),
      )
    if (selfAlreadyInCall) {
      if (bannerAlert.value?.roomId === roomId) hideBanner()
      return
    }

    // 静音房免打扰（不弹系统通知、不发提示音、不弹跨页浮条）。
    const room = conversations.state.rooms.find((r) => r.id === roomId)
    if (room?.muted) {
      if (bannerAlert.value?.roomId === roomId) hideBanner()
      return
    }

    const callKey = state.callId?.trim() || `${roomId}:${peerParticipant.sessionId}`
    if (dismissedCalls.has(callKey)) return

    const peer = resolvePeerInfo(roomId, peerParticipant.memberId)
    const alert: DirectCallFloatingAlert = {
      roomId,
      callId: callKey,
      peer,
      mode,
      startedAt: state.startedAt ?? null,
    }

    // 若浮条已在展示同一通通话但模式升级（例如语音升级视频/共享屏幕），原地更新文案而不重复响铃。
    if (bannerAlert.value && bannerAlert.value.callId === callKey) {
      if (bannerAlert.value.mode !== mode) {
        bannerAlert.value = { ...bannerAlert.value, mode }
      }
      return
    }

    // 按 callId 去重
    if (notifiedCalls.has(callKey)) return

    // 同会话 15 秒冷却
    const lastAt = lastNotifiedAtByRoom.get(roomId) ?? 0
    if (lastAt > 0 && now - lastAt < DIRECT_CALL_COOLDOWN_MS) return

    notifiedCalls.add(callKey)
    lastNotifiedAtByRoom.set(roomId, now)

    if (isWindowBackground()) {
      deliverBackgroundNotification(alert)
      if (!onChatPage.value && !directMedia.surfaces.includes(roomId)) {
        showBanner(alert)
      }
      return
    }

    if (!isViewingRoomInForeground(roomId)) {
      showBanner(alert)
      void playNotificationSound()
    }
  }

  function reset() {
    hideBanner()
    notifiedCalls.clear()
    dismissedCalls.clear()
    lastNotifiedAtByRoom.clear()
  }

  return {
    bannerAlert,
    setOnChatPage,
    setJoinHandler,
    processRoomStateEvent,
    showBanner,
    hideBanner,
    dismissBanner,
    joinAlert,
    reset,
  }
})
