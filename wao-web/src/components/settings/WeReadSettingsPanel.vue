<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import WaoButton from '@/components/ui/WaoButton.vue'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import { useConfirmAction } from '@/composables/confirmAction'
import { useWeReadStore } from '@/stores/weread'
import { toast } from '@/composables/toast'

const router = useRouter()
const weread = useWeReadStore()
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()

const apiKeyInput = ref('')
const showReplaceForm = ref(false)
const savingKey = ref(false)
const savingShare = ref(false)
const unbinding = ref(false)
const localError = ref('')

onMounted(() => {
  void weread.loadBinding()
})

async function handleSaveKey() {
  const key = apiKeyInput.value.trim()
  if (!key) {
    localError.value = '请输入微信读书官方 API Key'
    return
  }
  savingKey.value = true
  localError.value = ''
  try {
    await weread.saveBinding({ apiKey: key })
    apiKeyInput.value = ''
    showReplaceForm.value = false
    toast('已成功绑定微信读书，并开启私聊最近在读共享', 'ri-book-open-line')
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : '绑定失败，请核对 API Key 后重试'
  } finally {
    savingKey.value = false
  }
}

async function handleToggleShare() {
  if (!weread.bound || savingShare.value) return
  const next = !weread.shareReadingEnabled
  savingShare.value = true
  localError.value = ''
  try {
    await weread.saveBinding({ shareReadingEnabled: next })
    toast(next ? '已开启私聊共享最近在读（自动隐藏私密书）' : '已关闭私聊共享最近在读', 'ri-check-line')
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : '保存共享开关失败，请重试'
  } finally {
    savingShare.value = false
  }
}

function requestUnbind() {
  confirmAction({
    title: '解绑微信读书',
    description: '确认解绑后，服务端将立即物理删除加密后的 API Key 与本地阅读快照缓存。如需继续使用可随时重新绑定。',
    confirmLabel: '确认解绑',
    danger: true,
    run: async () => {
      unbinding.value = true
      localError.value = ''
      try {
        await weread.unbind()
        showReplaceForm.value = false
        apiKeyInput.value = ''
        toast('已解绑微信读书并物理清除加密凭据与缓存', 'ri-check-line')
      } catch (cause) {
        localError.value = cause instanceof Error ? cause.message : '解绑失败，请稍后重试'
        throw cause
      } finally {
        unbinding.value = false
      }
    },
  })
}

function goStudy() {
  void router.push('/reading')
}
</script>

<template>
  <section class="weread-settings" data-testid="weread-settings-panel">
    <div class="weread-head">
      <div class="weread-head-main">
        <span class="weread-icon" aria-hidden="true">
          <i class="ri-book-open-line" />
        </span>
        <div>
          <div class="weread-title-row">
            <h3 class="weread-title">微信读书官方 Skill</h3>
            <span class="weread-badge" :class="weread.bound ? 'is-bound' : 'is-unbound'">
              {{ weread.bound ? `已连接 · ${weread.keyHint}` : '未连接' }}
            </span>
          </div>
          <p class="weread-desc">
            连接微信读书官方 Agent API（v1.0.7），在首页感知本周阅读节奏，在知识库书房沉淀划线想法，并把长文与录音纪要一键送到微信读书。
          </p>
        </div>
      </div>
      <div v-if="weread.bound" class="weread-head-actions">
        <WaoButton variant="secondary" size="small" @click="goStudy">
          进入阅读书房 →
        </WaoButton>
      </div>
    </div>

    <div class="weread-guide">
      <p class="weread-guide-line">
        <i class="ri-shield-keyhole-line" aria-hidden="true" />
        <span>
          API Key 经服务端 AES-256-GCM 静态加密存库，绝不回传前端、绝不记录日志；解绑后立即物理清除密文与缓存。
        </span>
      </p>
      <p class="weread-guide-line">
        <i class="ri-qr-code-line" aria-hidden="true" />
        <span>
          获取方式：在微信读书官方开放平台 / Agent Skill 页面微信扫码登录，生成以 <code>wrk-</code> 开头的个人 API Key 后粘贴到下方。
        </span>
      </p>
    </div>

    <div v-if="localError || weread.bindingError" class="weread-error" role="alert">
      {{ localError || weread.bindingError }}
    </div>

    <form v-if="!weread.bound || showReplaceForm" class="weread-form" @submit.prevent="handleSaveKey">
      <label class="weread-label" for="weread-api-key-input">
        {{ weread.bound ? '更换微信读书 API Key' : '微信读书 API Key' }}
      </label>
      <div class="weread-input-row">
        <input
          id="weread-api-key-input"
          v-model="apiKeyInput"
          class="weread-input"
          type="password"
          autocomplete="off"
          spellcheck="false"
          placeholder="粘贴官方生成的 API Key（如 wrk-xxxxxxxx）"
          :disabled="savingKey"
        />
        <WaoButton type="submit" variant="primary" size="small" :loading="savingKey" :disabled="!apiKeyInput.trim()">
          {{ weread.bound ? '校验并更换' : '校验并绑定' }}
        </WaoButton>
        <WaoButton
          v-if="weread.bound"
          type="button"
          variant="ghost"
          size="small"
          :disabled="savingKey"
          @click="showReplaceForm = false; apiKeyInput = ''; localError = ''"
        >
          取消
        </WaoButton>
      </div>
    </form>

    <div v-if="weread.bound" class="weread-bound-controls">
      <div class="weread-toggle-row" data-testid="weread-share-toggle-row">
        <div class="weread-toggle-info">
          <div class="weread-toggle-name">私聊共享最近在读（默认开）</div>
          <div class="weread-toggle-desc">
            开启后，有共同私聊的伙伴可看到你 7 天内最新 1 本公开在读书；服务端强制过滤全部私密书（secret=1），绝不外泄。
          </div>
        </div>
        <button
          type="button"
          role="switch"
          class="weread-switch"
          :class="{ 'is-on': weread.shareReadingEnabled }"
          :aria-checked="weread.shareReadingEnabled"
          aria-label="私聊共享最近在读"
          :disabled="savingShare"
          data-testid="weread-share-switch"
          @click="handleToggleShare"
        >
          <span class="weread-switch-thumb" aria-hidden="true" />
        </button>
      </div>

      <div class="weread-bound-actions">
        <WaoButton
          v-if="!showReplaceForm"
          variant="secondary"
          size="small"
          @click="showReplaceForm = true; localError = ''"
        >
          更换 API Key
        </WaoButton>
        <WaoButton
          variant="danger"
          size="small"
          :disabled="unbinding"
          data-testid="weread-unbind-btn"
          @click="requestUnbind"
        >
          解绑并清除凭据
        </WaoButton>
      </div>
    </div>

    <ConfirmActionDialog
      v-if="confirmation"
      :action="confirmation"
      @close="dismissConfirmation"
    />
  </section>
</template>

<style scoped>
.weread-settings {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  margin-bottom: var(--wao-space-2);
}

.weread-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wao-space-2);
}

.weread-head-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  flex: 1;
}

.weread-icon {
  width: 34px;
  height: 34px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-weread-accent-soft);
  border: 1px solid var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
  display: grid;
  place-items: center;
  font-size: var(--wao-font-section);
  flex-shrink: 0;
}

.weread-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.weread-title {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.weread-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.weread-badge.is-bound {
  background: var(--wao-weread-accent-soft);
  border: 1px solid var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}

.weread-badge.is-unbound {
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-3);
}

.weread-desc {
  margin: 4px 0 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.55;
}

.weread-guide {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
}

.weread-guide-line {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.55;
}

.weread-guide-line i {
  color: var(--wao-weread-accent);
  flex-shrink: 0;
  margin-top: 2px;
}

.weread-guide-line code {
  font-family: var(--wao-font-mono);
  padding: 1px 4px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
}

.weread-error {
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  border: 1px solid var(--wao-danger-line);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.weread-form {
  display: grid;
  gap: 8px;
}

.weread-label {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text-2);
}

.weread-input-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.weread-input {
  flex: 1;
  min-width: 220px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
}

.weread-input:focus {
  outline: none;
  border-color: var(--wao-weread-accent);
  box-shadow: var(--wao-weread-accent-ring);
}

.weread-bound-controls {
  display: grid;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--wao-divider);
}

.weread-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
}

.weread-toggle-info {
  min-width: 0;
  flex: 1;
}

.weread-toggle-name {
  font-size: var(--wao-font-body);
  font-weight: 500;
  color: var(--wao-text);
}

.weread-toggle-desc {
  margin-top: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.5;
}

.weread-switch {
  position: relative;
  width: 36px;
  height: 21px;
  padding: 2px;
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.18s ease, border-color 0.18s ease;
}

.weread-switch.is-on {
  background: var(--wao-weread-accent);
  border-color: var(--wao-weread-accent);
}

.weread-switch-thumb {
  display: block;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--wao-on-primary);
  transform: translateX(0);
  transition: transform 0.18s ease;
}

.weread-switch.is-on .weread-switch-thumb {
  transform: translateX(15px);
}

.weread-bound-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
