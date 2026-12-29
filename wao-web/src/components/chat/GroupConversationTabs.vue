<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import * as api from '@/api/conversations'
import ChatFileCard from './ChatFileCard.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { personalNavigationIcon } from '@/config/navigationIcons'
import { useMessageLinks } from '@/composables/messageLinks'
const props = defineProps<{ room: string; canManage: boolean }>()
const emit = defineEmits<{ active: [value: boolean]; locate: [seq: number] }>()
const messageArtwork = personalNavigationIcon('communication')
const filesArtwork = personalNavigationIcon('files')
const messageLinks = useMessageLinks()
const tabs = [
  ['云文档', 'ri-file-cloud-fill', 'accent', filesArtwork],
  ['文件', 'ri-folder-3-fill', 'warning', personalNavigationIcon('group-files')],
  ['群公告', 'ri-megaphone-fill', 'warning', personalNavigationIcon('group-announcement')],
  ['Pin', 'ri-pushpin-2-fill', 'success', personalNavigationIcon('group-pin')],
] as const
const active = ref('消息'),
  links = ref<api.GroupLink[]>([]),
  announcement = ref(''),
  draft = ref<string>()
const entries = ref<api.GroupEntry[]>([]),
  more = ref(false),
  busy = ref(false),
  loading = ref(false),
  error = ref('')
const title = ref(''),
  url = ref(''),
  isDoc = ref(false)
const documents = computed(() => links.value.filter((l) => l.document))
let revision = 0
async function info() {
  const data = await api.groupInfo(props.room)
  links.value = data.links
  announcement.value = data.announcement || ''
}
async function loadEntries(append: boolean) {
  const ticket = ++revision
  loading.value = true
  try {
    const before = append ? entries.value[entries.value.length - 1]?.seq : undefined
    const values = await api.groupEntries(props.room, active.value === 'Pin', before)
    if (ticket === revision) {
      entries.value = append ? entries.value.concat(values) : values
      more.value = values.length === 60
    }
  } catch (e) {
    if (ticket === revision) error.value = String(e)
  } finally {
    if (ticket === revision) loading.value = false
  }
}
function select(value: string) {
  revision++
  active.value = value
  error.value = ''
  loading.value = false
  entries.value = []
  more.value = false
  emit('active', value !== '消息')
  if (value === 'Pin' || value === '文件') void loadEntries(false)
  else if (value !== '消息')
    void info().catch((e) => {
      error.value = String(e)
    })
}
async function change(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
function add() {
  void change(async () => {
    await api.addGroupLink(props.room, {
      title: title.value.trim(),
      url: url.value.trim(),
      document: isDoc.value,
    })
    await info()
    title.value = ''
    url.value = ''
    select(isDoc.value ? '云文档' : '消息')
  })
}
function saveAnnouncement() {
  void change(async () => {
    const text = draft.value || ''
    await api.setAnnouncement(props.room, text)
    announcement.value = text
    draft.value = undefined
  })
}
function addDocument() {
  isDoc.value = true
  select('管理群页签')
}
function locate(seq: number) {
  select('消息')
  emit('locate',seq)
}
defineExpose({ openMessages: () => select('消息') })
onMounted(() => {
  void info().catch((e) => {
    error.value = String(e)
  })
})
</script>
<template>
  <nav class="im-group-tabs" data-tauri-drag-region="deep" aria-label="群聊页签">
    <button aria-label="消息" :aria-pressed="active === '消息'" @click="select('消息')">
      <WaoActionIcon icon="ri-chat-voice-fill" v-bind="messageArtwork ?? {}" tone="accent" :selected="active === '消息'" /> 消息
    </button>
    <a
      v-for="link in links.filter((l) => !l.document)"
      :key="link.id"
      :href="link.url"
      target="_blank"
      rel="noopener noreferrer"
      @click="messageLinks.activate($event, link.url, link.title)"
      @auxclick.middle="messageLinks.activate($event, link.url, link.title)"
      ><WaoActionIcon icon="ri-links-line" :selected="false" /> {{ link.title }}</a
    >
    <button
      v-for="[name, icon, tone, artwork] in tabs"
      :key="name"
      :aria-label="name"
      :aria-pressed="active === name"
      @click="select(name)"
    >
      <WaoActionIcon :icon="icon" v-bind="artwork ?? {}" :tone="tone" :selected="active === name" /> {{ name }}
    </button>
    <button
      v-if="canManage"
      class="im-group-tabs-add"
      aria-label="管理群页签"
      title="管理群页签"
      @click="select('管理群页签')"
    >
      <WaoActionIcon icon="ri-add-circle-line" tone="accent" />
    </button>
  </nav>
  <div v-if="active !== '消息'" class="im-tab-page im-scroll im-grow">
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="active === '群公告'">
      <div v-if="draft === undefined">
        <p class="im-body">{{ announcement || '暂无群公告' }}</p>
        <button v-if="canManage" @click="draft = announcement">编辑群公告</button>
      </div>
      <form v-else @submit.prevent="saveAnnouncement">
        <textarea
          v-model="draft"
          class="im-field"
          rows="7"
          maxlength="12000"
          aria-label="群公告正文"
        />
        <button :disabled="busy">保存公告</button
        ><button type="button" :disabled="busy" @click="draft = undefined">取消</button>
      </form>
    </template>
    <template v-else-if="active === '管理群页签'">
      <form @submit.prevent="add">
        <input
          v-model="title"
          class="im-field"
          maxlength="60"
          required
          placeholder="名称"
          aria-label="页签名称"
        />
        <input
          v-model="url"
          class="im-field"
          type="url"
          required
          maxlength="2000"
          placeholder="https://"
          aria-label="页签网址"
        />
        <label><input v-model="isDoc" type="checkbox" /> 添加到云文档</label
        ><button :disabled="busy">添加</button>
      </form>
      <div v-for="l in links" :key="l.id" class="im-row">
        <span class="im-grow">{{ l.title }}</span>
        <button
          :disabled="busy"
          @click="
            change(async () => {
              await api.removeGroupLink(room, l.id)
              await info()
            })
          "
        >
          移除
        </button>
      </div>
    </template>
    <template v-else-if="active === '云文档'"
      ><p v-if="!documents.length">暂无群文档</p>
      <a
        v-for="l in documents"
        :key="l.id"
        :href="l.url"
        target="_blank"
        rel="noopener noreferrer"
        @click="messageLinks.activate($event, l.url, l.title, true)"
        @auxclick.middle="messageLinks.activate($event, l.url, l.title)"
        >{{ l.title }}</a
      >
      <button
        v-if="canManage"
        @click="addDocument"
      >
        添加文档链接
      </button></template
    >
    <template v-else>
      <div v-for="entry in entries" :key="entry.seq" class="im-row">
        <ChatFileCard
          v-if="active === '文件' && entry.fileName"
          :source="api.fileUrl(room, entry.seq, entry.fileIdx ?? 0)"
          :name="entry.fileName"
          :media-type="entry.mediaType || ''"
        />
        <button
          v-else
          class="im-grow im-clip"
          @click="locate(entry.seq)"
        >
          {{ entry.author }} · {{ entry.body || entry.fileName }}
        </button>
        <button
          v-if="active === 'Pin'"
          :disabled="busy"
          @click="
            change(async () => {
              await api.pinMessage(room, entry.seq, false)
              await loadEntries(false)
            })
          "
        >
          取消 Pin
        </button>
      </div>
      <p v-if="loading" aria-busy="true"></p>
      <p v-else-if="!entries.length && !error">
        {{ active === 'Pin' ? '还没有 Pin 的消息' : '暂无群文件' }}
      </p>
      <button v-if="more" :disabled="loading" @click="loadEntries(true)">加载更多</button>
    </template>
  </div>
</template>
