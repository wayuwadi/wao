<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { copyText } from '@/utils/clipboard'
import {
  musicLink, musicTarget, setupCommand, type MusicItem, type MusicRequest,
  type MusicResponse, type Control, type Library,
} from '@/api/neteaseMusic'

defineEmits<{ close: [] }>()
const cli = window.waoMusic
const connection = ref<MusicResponse>()
const ready = computed(() => connection.value?.status === 'ready')
const setup = computed(() => setupCommand(connection.value))
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const term = ref('')
const title = ref('')
const rows = ref<MusicItem[]>([])
const more = ref<MusicRequest>()
const parent = ref<{ title: string; rows: MusicItem[]; more?: MusicRequest; count: number }>()
const count = ref(30)
const sections: Record<Library, string> = {
  likes: '我的喜欢', daily: '每日推荐', created: '自建歌单', collected: '收藏歌单',
}
const controls: Record<Control, [string, string]> = {
  prev: ['上一首', 'ri-skip-back-fill'], pause: ['暂停', 'ri-pause-fill'],
  resume: ['继续', 'ri-play-fill'], next: ['下一首', 'ri-skip-forward-fill'],
}
const help = {
  install: '先在 Mac 终端安装官方 CLI，需要 Node.js 18 或更高版本。',
  configure: '入驻通过后，在终端输入应用凭证，选择网易云音乐 Mac 客户端或 mpv，再用手机扫码登录。凭证只填在终端。',
  login: '在终端运行登录命令，用网易云音乐 App 扫码授权。',
}
let disposed = false
onBeforeUnmount(() => { disposed = true })
onMounted(() => { if (cli) void request({ op: 'check' }) })

async function request(args: MusicRequest, label = '') {
  if (busy.value || !cli) return
  busy.value = true
  error.value = feedback.value = ''
  try {
    const result = await cli(args)
    if (disposed) return
    if (result.status !== 'ready') {
      connection.value = result
      title.value = ''
      parent.value = undefined
      rows.value = []
      more.value = undefined
      return
    }
    if (args.op === 'check') connection.value = result
    if (result.items) {
      if (args.offset) {
        rows.value.push(...result.items)
        count.value += 30
      } else {
        parent.value = args.op === 'tracks'
          ? { title: title.value, rows: rows.value, more: more.value, count: count.value } : undefined
        title.value = label
        rows.value = result.items
        count.value = 30
      }
      more.value = result.nextOffset ? { ...args, offset: result.nextOffset } : undefined
    } else if (args.op !== 'check') {
      feedback.value = '已发送' + label
    }
  } catch (reason) {
    error.value = String(reason)
  } finally {
    busy.value = false
  }
}

function back() {
  if (!parent.value) return
  rows.value = parent.value.rows
  title.value = parent.value.title
  count.value = parent.value.count
  more.value = parent.value.more
  parent.value = undefined
  feedback.value = error.value = ''
}
function select(item: MusicItem, op: 'play' | 'tracks') {
  const { kind, id, originalId } = item
  void request({ op, kind, id, originalId }, op === 'play' ? '播放请求 · ' + item.name : item.name)
}
async function visit(url: string) {
  error.value = feedback.value = ''
  if (!url) { error.value = '请粘贴 music.163.com 的歌曲或歌单完整链接'; return }
  try {
    if (window.waoOpenExternalLink) await window.waoOpenExternalLink(url)
    else window.open(url, '_blank', 'noopener,noreferrer')
  } catch { error.value = '未能打开网易云音乐，请重试' }
}
function search() {
  const keyword = term.value.trim()
  if (!keyword || busy.value) return
  if (ready.value && !/https?:\/\//i.test(keyword)) {
    if (keyword.length > 80) { error.value = '搜索词请控制在 80 个字符以内'; return }
    void request({ op: 'search', term: keyword }, '搜索 · ' + keyword)
  } else void visit(musicTarget(keyword))
}
</script>

<template>
  <SettingsDialogShell title="网易云音乐" icon="ri-netease-cloud-music-line" width="500px"
    :height="ready ? 'min(580px, 90dvh)' : 'auto'" @close="$emit('close')">
    <div class="music-body">
      <form @submit.prevent="search">
        <WaoField label="搜索歌曲或打开分享链接" v-slot="{ id }">
          <div class="search">
            <input :id="id" v-model="term" type="search" maxlength="512" placeholder="歌名、歌手或歌曲 / 歌单链接" />
            <WaoButton type="submit" variant="primary" :disabled="!term.trim() || busy">
              {{ /https?:\/\//i.test(term) ? '打开' : '搜索' }}
            </WaoButton>
          </div>
        </WaoField>
      </form>
      <div v-if="ready" class="sections">
        <button v-for="(label, op) in sections" :key="op" type="button" :disabled="busy"
          :aria-pressed="label === title || parent?.title === label" @click="request({ op }, label)">{{ label }}</button>
      </div>
      <div v-else-if="!busy" class="web">
        <p>在网易云音乐网页中搜索和播放。查看个人内容需要登录网易云音乐。</p>
        <div class="actions">
          <WaoButton @click="visit('https://music.163.com/#/my/m/music/playlist')">我的音乐 ↗</WaoButton>
          <WaoButton @click="visit('https://music.163.com/#/discover/recommend/taste')">每日推荐 ↗</WaoButton>
        </div>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="busy || feedback" role="status">{{ busy ? '正在连接网易云音乐…' : feedback }}</p>
      <section v-if="cli && !ready && !busy" class="setup">
        <strong>连接本机播放器</strong>
        <template v-if="connection && connection.status !== 'ready'">
          <p>{{ help[connection.status] }}</p>
          <details v-if="setup">
            <summary>查看终端命令</summary>
            <code>{{ setup }}</code>
          </details>
          <div class="actions">
            <WaoButton v-if="setup" variant="primary" @click="copyText(setup, '命令已复制，请在终端运行')">复制命令</WaoButton>
            <WaoButton @click="request({ op: 'check' })">重新检测</WaoButton>
            <WaoButton variant="ghost" @click="visit('https://developer.music.163.com/st/developer/controlCenter/appManage')">开放平台 ↗</WaoButton>
          </div>
        </template>
        <WaoButton v-else @click="request({ op: 'check' })">重新检测</WaoButton>
      </section>
      <template v-if="ready">
        <div v-if="title" class="heading">
          <WaoButton v-if="parent" variant="ghost" :disabled="busy" @click="back">返回</WaoButton>
          <strong>{{ title }}</strong><span>{{ rows.length }} 项</span>
        </div>
        <div v-if="!busy && !rows.length && !error" class="empty">
          <WaoActionIcon icon="ri-album-line" tone="accent" variant="tile" />
          <p>{{ title ? '暂无内容' : '已连接本机播放器，搜索歌曲或选择歌单' }}</p>
        </div>
        <div v-if="rows.length" class="results" :aria-busy="busy">
          <div v-for="(item, index) in rows.slice(0, count)" :key="item.originalId + '-' + index" class="track">
            <button class="name" :disabled="busy || !item.id" :title="item.name"
              @click="select(item, item.kind === 'song' ? 'play' : 'tracks')">
              <WaoActionIcon :icon="item.kind === 'playlist' ? 'ri-play-list-2-line' : 'ri-music-2-line'" />
              <span>{{ item.name }}<small v-if="!item.id || item.artist">{{ item.id ? item.artist : '暂不可播' }}</small></span>
            </button>
            <button :aria-label="'播放' + item.name" :disabled="busy || !item.id" @click="select(item, 'play')">
              <WaoActionIcon icon="ri-play-circle-line" tone="accent" />
            </button>
            <button :aria-label="'在网易云打开' + item.name" @click="visit(musicLink(item))">
              <WaoActionIcon icon="ri-external-link-line" />
            </button>
          </div>
          <WaoButton v-if="count < rows.length" variant="ghost" @click="count += 30">显示更多</WaoButton>
          <WaoButton v-else-if="more" variant="ghost" :disabled="busy" @click="request(more)">加载下一页</WaoButton>
        </div>
      </template>
    </div>
    <template v-if="ready" #footer>
      <details v-if="setup" class="disconnect">
        <summary>管理本机授权</summary>
        <p>在终端运行命令退出此工作区的网易云 CLI 登录。重新打开面板可检测登录状态。</p>
        <code>{{ setup }}</code>
        <WaoButton variant="ghost" @click="copyText(setup, '退出命令已复制，请在终端运行')">复制退出命令</WaoButton>
      </details>
      <div class="controls">
        <button v-for="([label, icon], op) in controls" :key="op" :disabled="busy" :aria-label="label" :title="label"
          @click="request({ op }, label + '指令')"><WaoActionIcon :icon="icon" /></button>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.music-body, .web, .setup { display: flex; flex-direction: column; gap: var(--wao-space-2); min-width: 0; }
.music-body { padding: var(--wao-space-2); min-height: 0; overflow-y: auto; overflow-x: hidden; overflow-wrap: anywhere; }
.search, .actions, .controls, .track, .heading, .sections { display: flex; align-items: center; gap: var(--wao-space-1); }
.search button, .heading button, .heading span { flex: none; }
.actions { flex-wrap: wrap; }
.sections { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.controls { justify-content: space-evenly; }
p, small, .heading span { color: var(--wao-text-3); font-size: var(--wao-font-help); margin: 0; }
small { display: block; }
.error { color: var(--wao-danger-strong); }
.setup, code { background: var(--wao-bg-sub); padding: var(--wao-space-2); border-radius: var(--wao-radius-card); }
.setup { align-items: flex-start; gap: var(--wao-space-1); }
.disconnect { max-height: 24dvh; overflow: auto; }
summary { cursor: pointer; color: var(--wao-primary-text); font-size: var(--wao-font-help); }
details { min-width: 0; max-width: 100%; }
code { display: block; margin-top: var(--wao-space-1); word-break: break-all; background: var(--wao-bg-card); padding: var(--wao-space-1); font-size: var(--wao-font-caption); user-select: text; }
.empty { display: grid; justify-items: center; gap: var(--wao-space-2); margin: auto; padding: var(--wao-space-3); }
.track + .track { border-top: 1px solid var(--wao-line); }
.track button, .controls button, .sections button {
  background: transparent; color: var(--wao-text); border: 0; border-radius: var(--wao-radius-control);
  display: flex; align-items: center; justify-content: center; gap: var(--wao-space-1); font: inherit;
  min-height: 40px; min-width: 36px; padding: 0; cursor: pointer;
}
.controls button { min-width: 44px; min-height: 44px; }
.sections button { font-size: var(--wao-font-help); }
.track .name { flex: 1; min-width: 0; justify-content: flex-start; text-align: left; padding-block: var(--wao-space-1); }
.name span, small, .heading strong { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
button:disabled { cursor: default; }
.track button:disabled { color: var(--wao-text-3); }
.track button:enabled:hover, .controls button:enabled:hover, .sections button:hover { background: var(--wao-bg-hover); }
.sections button[aria-pressed=true] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.results { overflow-x: hidden; overflow-y: auto; min-height: 100px; }
@media (max-width: 390px) { .sections { grid-template-columns: repeat(2, 1fr); } }
@media (pointer: coarse) { .track button, .sections button { min-height: 44px; min-width: 44px; } }
</style>
