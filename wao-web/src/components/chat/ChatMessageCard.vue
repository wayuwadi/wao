<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import WaoCard from '@/components/ui/WaoCard.vue'

const types = {
  web: { icon: 'ri-links-line', label: '网页' },
  note: { icon: 'ri-sticky-note-line', label: '小记' },
  task: { icon: 'ri-checkbox-circle-line', label: '待办' },
  comment: { icon: 'ri-at-line', label: '任务评论' },
  event: { icon: 'ri-calendar-event-line', label: '日程事项' },
  drawing: { icon: 'ri-draft-line', label: '草图' },
  document: { icon: 'ri-file-text-line', label: '文档' },
  bot: { icon: 'ri-notification-3-line', label: '群通知' },
}

const props = defineProps<{
  kind: keyof typeof types
  title?: string
  hideHeading?: boolean
  icon?: string
  previewLabel?: string
  previewBusy?: boolean
  excerpt?: string
  fields?: { label: string; value: string }[]
  context?: string
  action?: string
  actionLabel?: string
  link?: { href: string; label: string }
}>()
defineEmits<{ preview: [] }>()

const showHeading = computed(() => !props.hideHeading && !!props.title?.trim())
const accessibleTitle = computed(() => props.title?.trim() || types[props.kind].label)

const manualCopy = ref(false)
const original = ref<HTMLInputElement>()
watch(() => props.link?.href, () => { manualCopy.value = false })
async function copyLink() {
  const href = props.link?.href
  if (!href) return
  const copied = await copyToClipboard(href)
  if (href !== props.link?.href) return
  manualCopy.value = !copied
  if (copied) return toast('已复制链接', 'ri-file-copy-line')
  await nextTick()
  original.value?.select()
  toast('请手动复制已选中的链接')
}
</script>

<template>
  <WaoCard class="chat-message-card" :class="{ 'no-heading': !showHeading }" :data-kind="kind">
    <div v-if="showHeading" class="card-heading">
      <i :class="icon || types[kind].icon" aria-hidden="true" />
      <strong>{{ title }}</strong>
    </div>
    <div v-if="excerpt || fields?.length || $slots.default" class="card-content">
      <div v-if="excerpt" class="card-excerpt" :role="kind === 'web' ? 'status' : undefined">{{ excerpt }}</div>
      <slot />
      <dl v-if="fields?.length">
        <div v-for="field in fields" :key="field.label">
          <dt>{{ field.label }}</dt>
          <dd>{{ field.value }}</dd>
        </div>
      </dl>
    </div>
    <div v-if="action" class="card-footer">
      <span v-if="kind === 'web'" dir="ltr">{{ context }}</span>
      <span v-else class="card-meta">
        <i v-if="!showHeading" class="footer-icon" :class="icon || types[kind].icon" aria-hidden="true" />
        {{ types[kind].label }}<template v-if="context"> · {{ context }}</template>
      </span>
      <div v-if="link" class="card-links">
        <button type="button" class="link-tool" @click.stop="copyLink">复制链接</button>
        <button v-if="previewLabel" type="button" class="link-tool" :disabled="previewBusy"
          :title="'预览 ' + context" @click.stop="$emit('preview')">{{ previewLabel }}</button>
        <a class="card-action im-card-link" :href="link.href" :data-link-label="link.label"
          :title="accessibleTitle" :aria-label="actionLabel || action + ' ' + accessibleTitle" target="_blank" rel="noopener noreferrer">
          {{ action }}
        </a>
        <button type="button" class="im-link-options" aria-label="链接打开方式" title="链接打开方式" aria-haspopup="menu">
          <i class="ri-arrow-down-s-line" aria-hidden="true" />
        </button>
      </div>
      <button v-else class="card-action" type="button" aria-haspopup="dialog"
        :title="accessibleTitle" :aria-label="actionLabel || action + ' ' + accessibleTitle" @click.stop="$emit('preview')">
        {{ action }} <i class="ri-arrow-right-s-line" aria-hidden="true" />
      </button>
    </div>
    <input v-if="link && manualCopy" ref="original" class="original-url" :value="link.href" readonly
      aria-label="原链接" @click.stop="original?.select()" />
  </WaoCard>
</template>

<style scoped>
.wao-card.chat-message-card {
  --accent: var(--wao-primary-text);
  --pad: clamp(12px, 4cqi, var(--wao-space-2));
  position: relative;
  box-sizing: border-box;
  width: 30rem;
  max-width: 100%;
  padding: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
  line-height: 1.6;
  font-size: var(--wao-font-body);
  border-color: var(--wao-line-control);
}
.chat-message-card:is([data-kind="task"], [data-kind="comment"]) { --accent: var(--wao-success-strong); }
.chat-message-card[data-kind="event"] { --accent: var(--wao-warning-strong); }
.chat-message-card[data-kind="drawing"] { --accent: color-mix(in srgb, var(--wao-im-violet) 80%, var(--wao-text)); }
.chat-message-card[data-kind="bot"] {
  --accent: var(--ink, var(--wao-primary-text));
  width: 35rem;
}
.card-heading {
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: 12px var(--pad);
  font-size: var(--wao-font-card-title);
  line-height: 1.4;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, var(--wao-bg-card));
}
.card-heading i { font-size: 1.2em; line-height: 1.17; }
.card-heading strong { font-weight: var(--wao-weight-heading); }
.card-heading strong, .card-excerpt {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
[data-kind="bot"] .card-heading strong { display: block; }
.card-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wao-space-1);
  padding: 12px var(--pad);
}
.chat-message-card.no-heading .card-content {
  padding: var(--wao-space-2) var(--pad);
}
.chat-message-card.no-heading .card-excerpt {
  color: var(--wao-text);
  line-height: 1.65;
  -webkit-line-clamp: 4;
}
.card-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.card-footer .footer-icon {
  color: var(--accent);
  font-size: var(--wao-font-body);
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(8rem, 100%), 1fr));
  gap: var(--wao-space-1);
  margin: 0;
}
dt { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
dd { margin: 0; }
.card-footer, .card-links, .card-footer .card-action {
  display: flex;
  align-items: center;
}
.card-footer {
  margin: 0 var(--pad);
  justify-content: space-between;
  flex-wrap: wrap;
  column-gap: var(--wao-space-1);
  min-height: 40px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.card-content + .card-footer { border-top: 1px solid var(--wao-line); }
.card-footer .card-action, .card-links button {
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: var(--accent);
  cursor: pointer;
  text-decoration: none;
  min-height: 40px;
}
.card-links, .card-footer > button { margin-inline-start: auto; }
.card-footer i { font-size: var(--wao-font-section); }
.card-action::after { content: ''; position: absolute; inset: 0; }
.chat-message-card:has(.card-action:hover) { border-color: var(--accent); }
.chat-message-card:has(.card-action:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
.card-links { flex-wrap: wrap; justify-content: flex-end; }
.card-links .link-tool {
  position: relative;
  z-index: 1;
  padding-inline: var(--wao-space-1);
  margin-inline-end: 4px;
}
.card-links .link-tool:disabled { color: var(--wao-text-3); cursor: wait; }
.card-links button:hover:not(:disabled) { background: var(--wao-bg-hover); }
.original-url {
  position: relative;
  display: block;
  box-sizing: border-box;
  width: calc(100% - 2 * var(--pad));
  margin: 0 var(--pad) var(--wao-space-1);
  color: var(--wao-text);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: var(--wao-space-1);
  user-select: text;
}
.card-links .im-link-options {
  position: relative;
  width: 32px;
  margin-inline-start: 4px;
  margin-inline-end: 0;
  color: var(--wao-text-3);
}
@media (pointer: coarse) {
  .card-links .im-link-options { width: 44px; }
  .card-footer .card-action, .card-links button { min-height: 44px; }
}
</style>
