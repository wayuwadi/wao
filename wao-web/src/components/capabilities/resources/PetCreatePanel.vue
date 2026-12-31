<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { onMounted, onUnmounted, reactive, ref, shallowRef, toRaw, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { fetchPublisher, savePublisher, type SkillPublisher } from '@/api/skills'
import { createPet } from '@/api/pets'
import { clearPetDraft, readPetDraft, writePetDraft } from '@/utils/petDrafts'
import RepositoryPetPreview from '@/components/assistant/RepositoryPetPreview.vue'
const session = useSessionStore(),
  router = useRouter(),
  owner = session.userId
const form = reactive({
  mode: 'zip',
  slug: '',
  name: '',
  description: '',
  version: 2,
  source: '',
  license: 'ALL-RIGHTS-RESERVED',
})
const file = shallowRef<File | null>(null),
  preview = ref(''),
  publisher = ref<SkillPublisher | null>(null),
  identity = reactive({ handle: '', displayName: '' })
const loading = ref(true),
  saving = ref(false),
  error = ref(''),
  draftStatus = ref(''),
  ready = ref(false),
  dirty = ref(false),
  draftFailed = ref(false),
  draftPending = ref(false),
  imageValid = ref(false),
  imageChecking = ref(false),
  imageError = ref('')
let revision = 0,
  queue: Promise<void> = Promise.resolve()
function persist() {
  if (!ready.value) return
  dirty.value = true
  draftPending.value = true
  const current = ++revision
  draftStatus.value = '正在保存本地草稿…'
  const snapshot = { ...toRaw(form), file: file.value, identity: { ...toRaw(identity) } }
  queue = queue
    .catch(() => {})
    .then(() => writePetDraft(owner, snapshot))
    .then(() => {
      if (current === revision) {
        draftStatus.value = '本地草稿已保存（含所选文件）'
        draftFailed.value = false
        draftPending.value = false
      }
    })
    .catch(() => {
      if (current !== revision) return
      draftPending.value = false
      draftFailed.value = true
      draftStatus.value = '本地草稿保存失败，请重试；离开页面前先保存宠物。'
    })
}
async function flushDraftQueue() {
  let current: Promise<void>
  do {
    current = queue
    await current
  } while (current !== queue)
}
watch(form, persist)
watch(identity, persist)
watch(file, persist)
watch([file, () => form.mode], () => {
  if (preview.value) URL.revokeObjectURL(preview.value)
  preview.value = ''
  imageValid.value = false
  imageChecking.value = false
  imageError.value = ''
  if (form.mode !== 'create' || !file.value) return
  const selected = file.value,
    url = URL.createObjectURL(selected)
  preview.value = url
  imageChecking.value = true
  if (!form.slug) form.slug = `pet-${crypto.randomUUID().slice(0, 8)}`
  const image = new Image()
  image.onload = () => {
    if (preview.value !== url) return
    imageChecking.value = false
    imageValid.value = image.width === 1536 && [1872, 2288].includes(image.height)
    if (imageValid.value) form.version = image.height === 1872 ? 1 : 2
    else
      imageError.value = `这张图片为 ${image.width}×${image.height}，需要完整动作图集（1536×1872 或 1536×2288）。单张照片不能直接使用，请展开“如何制作图集？”准备素材。`
  }
  image.onerror = () => {
    if (preview.value !== url) return
    imageChecking.value = false
    imageError.value = '图片无法读取，请重新选择有效的 PNG/WebP 动作图集。'
  }
  image.src = url
})
function choose(event: Event) {
  const selected = (event.target as HTMLInputElement).files?.[0]
  if (!selected) return
  if (selected.size > 10 * 1024 * 1024) {
    error.value = '文件超过 10 MiB'
    return
  }
  error.value = ''
  file.value = selected
}
async function initialize() {
  loading.value = true
  error.value = ''
  try {
    publisher.value = await fetchPublisher()
    if (!ready.value) {
      const draft = await readPetDraft(owner)
      if (draft) {
        const { file: saved, identity: savedIdentity, ...fields } = draft
        if (savedIdentity) Object.assign(identity, savedIdentity)
        Object.assign(form, fields)
        file.value = saved
        dirty.value = true
        draftStatus.value = '已恢复本地草稿及所选文件'
      }
    }
    ready.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '加载失败，请重试'
  } finally {
    loading.value = false
  }
}
async function saveIdentity() {
  saving.value = true
  error.value = ''
  try {
    publisher.value = await savePublisher({ ...identity })
  } catch (e) {
    error.value = e instanceof Error ? e.message : '作者身份保存失败'
  } finally {
    saving.value = false
  }
}
async function submit() {
  if (!file.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const body = new FormData()
    body.append('source', form.source)
    body.append('license', form.license)
    if (form.mode === 'zip') body.append('archive', file.value)
    else {
      if (!imageValid.value) throw new Error('请选择尺寸正确且可解码的图集')
      body.append('sprite', file.value)
      body.append(
        'manifest',
        JSON.stringify({
          id: form.slug,
          displayName: form.name,
          description: form.description,
          spriteVersionNumber: form.version,
          spritesheetPath: file.value.type === 'image/png' ? 'spritesheet.png' : 'spritesheet.webp',
          kind: 'animal',
        }),
      )
    }
    await createPet(body)
    await flushDraftQueue()
    try {
      await clearPetDraft(owner)
    } catch {
      /* 已落库的包可从我的宠物恢复 */
    }
    dirty.value = false
    draftStatus.value = '宠物已保存'
    await router.push('/capabilities?area=published&type=Pet')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败，草稿仍在，请重试'
  } finally {
    saving.value = false
  }
}
function unload(event: BeforeUnloadEvent) {
  if (dirty.value && (draftPending.value || draftFailed.value || saving.value)) {
    event.preventDefault()
    event.returnValue = ''
  }
}
useSaveBeforeRefresh(async () => {
  if (saving.value) throw new Error('宠物正在保存，请完成后再刷新')
  if (draftFailed.value) persist()
  await flushDraftQueue()
  if (draftPending.value || draftFailed.value)
    throw new Error('宠物本地草稿尚未保存，请重试后再刷新')
})
onBeforeRouteLeave(async () => {
  if (saving.value && dirty.value) return false
  await flushDraftQueue()
  if (dirty.value && draftFailed.value)
    return confirmDiscard('本地草稿未保存，离开将丢失输入。仍要离开吗？')
})
onMounted(() => {
  void initialize()
  window.addEventListener('beforeunload', unload)
})
onUnmounted(() => {
  if (preview.value) URL.revokeObjectURL(preview.value)
  window.removeEventListener('beforeunload', unload)
})
</script>
<template>
  <section class="pet-create">
    <header class="pet-header">
      <h1>添加自己的宠物</h1>
      <RouterLink class="pet-store-link" to="/capabilities?type=Pet">去宠物仓库挑选</RouterLink>
    </header>
    <div v-if="loading" aria-busy="true"></div>
    <div v-if="error" class="hub-error" role="alert">
      {{ error }}
      <button v-if="!ready || !publisher" class="hub-button" @click="initialize">重新加载</button>
    </div>
    <form v-if="!loading && ready && !publisher" class="hub-card pet-card" @submit.prevent="saveIdentity">
      <h2>建立公开作者身份</h2>
      <p v-if="draftStatus" class="hub-status" role="status">{{ draftStatus }}</p>
      <label class="hub-field"
        >公开标识（建立后不可修改）<input
          v-model="identity.handle"
          required
          pattern="[a-z0-9][a-z0-9-]{2,31}"
          maxlength="32"
          class="hub-input" /></label
      ><label class="hub-field"
        >作者昵称<input
          v-model="identity.displayName"
          required
          maxlength="60"
          class="hub-input" /></label
      ><div class="hub-actions"><button class="hub-button primary" :disabled="saving">
        {{ saving ? '保存中…' : '保存作者身份' }}
      </button></div>
    </form>
    <form v-if="!loading && ready && publisher" class="hub-card pet-card" @submit.prevent="submit">
      <p class="pet-meta">发布者：{{ publisher.displayName }} · @{{ publisher.handle }}</p>
      <fieldset :disabled="saving" class="pet-fieldset">
        <label class="hub-field"
          >创建方式<select v-model="form.mode" class="hub-input" @change="file = null">
            <option value="zip">上传已有宠物 ZIP</option>
            <option value="create">用自己的图集创造宠物</option>
          </select></label
        ><template v-if="form.mode === 'create'"
          ><label class="hub-field"
            >宠物名称<input v-model="form.name" required maxlength="100" class="hub-input" /></label
          ><label class="hub-field"
            >角色描述<textarea
              v-model="form.description"
              required
              maxlength="1000"
              class="hub-input"
              rows="3"
            ></textarea>
          </label>
          <details class="pet-disclosure">
            <summary>高级选项：宠物标识</summary>
            <label class="hub-field"
              >宠物标识<input
                v-model="form.slug"
                class="hub-input"
                required
                maxlength="64"
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                placeholder="仅支持小写英文、数字和连字符"
            /></label>
          </details>
          <details class="pet-disclosure">
            <summary>如何制作图集？</summary>
            <p class="hub-note">
              透明 PNG/WebP，每格 192×208；依次为待机(6)、右跑(8)、左跑(8)、挥手(4)、跳跃(5)、失败(8)、等待(6)、工作(6)、审阅(6)，v2 末两行为 16 个视线方向。
            </p>
            <a
              class="pet-ref-link"
              href="https://github.com/astandrik/codex-pets"
              target="_blank"
              rel="noopener noreferrer"
              >查看开源格式参考</a
            >
          </details></template
        ><label class="hub-field"
          >{{ form.mode === 'zip' ? '选择宠物 ZIP' : '选择完整 PNG/WebP 图集' }}（≤ 10 MiB）<input
            :key="form.mode"
            type="file"
            :accept="form.mode === 'zip' ? '.zip' : '.png,.webp'"
            @change="choose"
        /></label>
        <p v-if="file" class="hub-note">
          已选择 / 恢复：{{ file.name }} · {{ (file.size / 1024).toFixed(1) }} KiB
        </p>
        <p v-if="imageChecking" class="hub-status" role="status">正在识别图集并准备动作预览…</p>
        <p v-if="imageError" class="hub-error" role="alert">{{ imageError }}</p>
        <p v-if="imageValid" class="hub-note">
          已自动识别{{ form.version === 1 ? '基础动作图集' : '含视线动作的图集' }}，请确认下方预览。
        </p>
        <RepositoryPetPreview v-if="preview && imageValid" :src="preview" :version="form.version" />
        <label class="hub-field"
          >素材来源 / 原作者<input
            v-model="form.source"
            required
            maxlength="500"
            class="hub-input"
            placeholder="原创请注明；使用他人素材请填写原作者与来源" /></label
        ><label class="hub-field"
          >素材授权<select v-model="form.license" class="hub-input">
            <option>ALL-RIGHTS-RESERVED</option>
            <option>CC0-1.0</option>
            <option>CC-BY-4.0</option>
            <option>MIT</option>
            <option>Apache-2.0</option>
          </select></label
        >
        <p v-if="draftStatus" class="hub-status" role="status">{{ draftStatus }}</p>
        <button v-if="draftFailed" type="button" class="hub-button" @click="persist">
          重试保存草稿
        </button>
        <div class="hub-actions">
          <button
            class="hub-button primary"
            :disabled="saving || !file || (form.mode === 'create' && !imageValid)"
          >
            {{ saving ? '正在校验并保存…' : '保存私人宠物' }}</button
          ><RouterLink class="hub-button" to="/capabilities?area=published&type=Pet">我的宠物</RouterLink>
        </div>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.pet-create {
  max-width: 780px;
  margin: 0 auto;
}
.pet-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-2);
  margin-bottom: var(--wao-space-2);
}
.pet-header h1 {
  margin: 0;
  font-size: var(--wao-font-title);
  color: var(--wao-text);
}
.pet-store-link,
.pet-ref-link {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-decoration: underline;
}
.pet-store-link:hover,
.pet-ref-link:hover {
  color: var(--wao-text);
}
.pet-card {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: none;
}
.pet-meta {
  margin: 0 0 var(--wao-space-2);
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.pet-fieldset {
  border: 0;
  padding: 0;
  margin: 0;
}
.pet-disclosure {
  margin: var(--wao-space-1) 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
.pet-disclosure summary {
  cursor: pointer;
  color: var(--wao-text-2);
}
</style>
