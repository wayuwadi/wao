import { computed } from 'vue'
import type { StageFocus, useDirectMedia } from '@/stores/directMedia'

export interface StageTile {
  key: StageFocus
  stream: MediaStream | null
  label: string
  initial: string
  mirrored: boolean
  fit: 'cover' | 'contain'
  micOn: boolean
  speaking: boolean
  showMic: boolean
  placeholder: string
  /** 点击该格时的无障碍提示。 */
  action: string
}

/**
 * 共享屏幕工作区的画面格：共享屏幕 / 对方摄像头 / 我的摄像头。
 * 主舞台展示 `stageFocus` 对应的一格，其余作为可点击互换的小画面；停靠舞台与悬浮小窗共用。
 */
export function useStageTiles(media: ReturnType<typeof useDirectMedia>, peerName: () => string) {
  const tiles = computed<StageTile[]>(() => {
    const name = peerName()
    const list: StageTile[] = []
    const owner = media.screenOwner
    if (owner) {
      list.push({
        key: 'screen',
        stream: media.stageStream,
        label: owner === 'me' ? '我的屏幕' : `${name}的屏幕`,
        initial: owner === 'me' ? '我' : name.slice(0, 1),
        mirrored: false,
        fit: 'contain',
        micOn: false,
        speaking: false,
        showMic: false,
        placeholder: owner === 'me' ? '正在获取屏幕画面…' : '正在接收屏幕画面…',
        action: '点击切回共享屏幕',
      })
    }
    if (media.peerCameraVisible) {
      list.push({
        key: 'peer-camera',
        stream: media.remoteCamera,
        label: name,
        initial: name.slice(0, 1),
        mirrored: false,
        fit: 'cover',
        micOn: !!media.activePeerState?.audioOn,
        speaking: media.speaking.remote,
        showMic: true,
        placeholder: '正在接通画面…',
        action: `点击切换为主画面：${name}的摄像头`,
      })
    }
    if (media.cameraOn) {
      list.push({
        key: 'my-camera',
        stream: media.localCamera,
        label: '我',
        initial: '我',
        mirrored: true,
        fit: 'cover',
        micOn: media.micOn,
        speaking: media.speaking.local && media.micOn,
        showMic: true,
        placeholder: '',
        action: '点击切换为主画面：我的摄像头',
      })
    }
    return list
  })
  const main = computed(() => tiles.value.find((tile) => tile.key === media.stageFocus) ?? tiles.value[0] ?? null)
  const thumbs = computed(() => tiles.value.filter((tile) => tile.key !== main.value?.key))
  return { tiles, main, thumbs }
}
