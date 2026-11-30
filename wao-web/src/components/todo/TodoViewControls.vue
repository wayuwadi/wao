<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import CellMenu from '@/components/task/CellMenu.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { TODO_GROUPS, TODO_SORTS, TODO_VIEWS, type TodoViewSettings, type TodoDisplaySettings } from '@/utils/todoViewSettings'

const props = withDefaults(defineProps<{ selection: string; view: TodoViewSettings; display: TodoDisplaySettings; syncError: string; ready?: boolean }>(),{ready:true})
const emit = defineEmits<{ view: [Partial<TodoViewSettings>]; display: [Partial<TodoDisplaySettings>]; retry: [] }>()
const more = ref<HTMLElement | null>(null), order = ref<HTMLElement | null>(null)
const menu = ref<'view' | 'order' | null>(null)
const orderPage = ref<'group' | 'sort' | 'direction' | null>(null)
const settingsOpen = ref(false)
const orderPanel = ref<HTMLElement | null>(null)
const layouts = computed(() => TODO_VIEWS.filter(v => props.selection !== 'abandoned' || v.id !== 'quadrant'))
const directions = computed(() => props.view.sort === 'priority'
  ? { asc: '从低到高', desc: '从高到低' }
  : { asc: '升序', desc: '降序' })
const groupLabel = computed(() => props.view.group === 'auto' ? props.view.layout === 'board' ? '状态' : props.selection === 'today' ? '时间' : '默认' : TODO_GROUPS[props.view.group])
const canToggleCompleted = computed(() => !['completed', 'abandoned'].includes(props.selection))
function toggle(kind: 'view' | 'order') {
  if (!props.ready) return
  menu.value = menu.value === kind ? null : kind
  orderPage.value = null
}
async function closeAndFocus(anchor: HTMLElement | null) {
  menu.value = null
  await nextTick()
  if (anchor?.isConnected) anchor.focus()
  else document.querySelector<HTMLButtonElement>('.view-controls [aria-label="更多视图选项"]')?.focus()
}
async function orderSection(page: typeof orderPage.value, focusLabel?: string) {
  orderPage.value = page
  await nextTick()
  const buttons = Array.from(orderPanel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  ;(focusLabel ? buttons.find(button => button.dataset.section === focusLabel) : buttons[0])?.focus()
}
function chooseOrder(value: Partial<TodoViewSettings>) {
  emit('view', value)
  void orderSection(null, orderPage.value ?? undefined)
}
async function openSettings() {
  closeAndFocus(more.value)
  await nextTick()
  settingsOpen.value = true
}
watch(() => props.selection, () => { menu.value = null; settingsOpen.value = false })
</script>

<template>
  <div class="view-controls" :aria-busy="!ready">
    <span v-if="!ready && !syncError" role="status">正在读取视图设置…</span>
    <button v-if="view.layout!=='quadrant'" :disabled="!ready" ref="order" class="control" type="button" title="分组与排序" aria-label="分组与排序" aria-haspopup="menu" :aria-expanded="menu==='order'" @click="toggle('order')"><i class="ri-sort-desc" aria-hidden="true" /></button>
    <button :disabled="!ready" ref="more" class="control view-trigger" type="button" title="更多视图选项" aria-label="更多视图选项" aria-haspopup="menu" :aria-expanded="menu==='view'" @click="toggle('view')"><span>视图</span><i class="ri-more-line" aria-hidden="true" /></button>
  </div>
  <CellMenu v-if="menu==='view'" :anchor="more" class="todo-view-menu" :min-width="284" align-end aria-label="视图选项" @close="menu=null">
    <span class="menu-caption" role="presentation">视图</span>
    <div class="view-grid" role="none">
      <button v-for="item in layouts" :key="item.id" class="view-tile" :class="{ 'quadrant-tile': item.id==='quadrant' }" type="button"
        role="menuitemradio" :aria-label="item.label" :aria-checked="view.layout===item.id"
        @click="emit('view',{layout:item.id}); closeAndFocus(more)">
        <i :class="item.icon" aria-hidden="true" /><span>{{ item.label }}</span>
        <i v-if="item.id==='quadrant' && view.layout===item.id" class="ri-check-line tile-check" aria-hidden="true" />
      </button>
    </div>
    <div class="view-options-list" role="none">
      <button v-if="view.layout==='quadrant'" type="button" role="menuitemcheckbox" :aria-checked="view.sort==='followUp'" @click="emit('view',{sort:view.sort==='followUp'?'manual':'followUp',direction:'asc'})">
        <i class="ri-sort-desc" aria-hidden="true" /> 最久未跟进<span class="option-switch" aria-hidden="true" />
      </button>
      <button v-if="canToggleCompleted" type="button" role="menuitemcheckbox" :aria-checked="view.showDone" @click="emit('view',{showDone:!view.showDone})">
        <i class="ri-checkbox-circle-line" aria-hidden="true" /> 显示已完成<span class="option-switch" aria-hidden="true" />
      </button>
      <button v-if="view.layout!=='quadrant'" type="button" role="menuitemcheckbox" :aria-checked="view.showDetails" @click="emit('view',{showDetails:!view.showDetails})">
        <i class="ri-list-unordered" aria-hidden="true" /> 显示详细<span class="option-switch" aria-hidden="true" />
      </button>
      <button type="button" role="menuitem" @click="openSettings"><i class="ri-settings-4-line" aria-hidden="true" /> 显示设置<i class="ri-arrow-right-s-line settings-arrow" aria-hidden="true" /></button>
    </div>
  </CellMenu>
  <CellMenu v-if="menu==='order'" :anchor="order" :min-width="232" align-end aria-label="分组与排序" @close="menu=null">
    <div ref="orderPanel" class="order-panel" role="none">
      <template v-if="!orderPage">
        <button type="button" role="menuitem" data-section="group" @click="orderSection('group')"><span><i class="ri-layout-row-line" aria-hidden="true" /> 分组</span><small>{{ groupLabel }} <i class="ri-arrow-right-s-line" aria-hidden="true" /></small></button>
        <button type="button" role="menuitem" data-section="sort" @click="orderSection('sort')"><span><i class="ri-sort-desc" aria-hidden="true" /> 排序</span><small>{{ TODO_SORTS[view.sort] }} <i class="ri-arrow-right-s-line" aria-hidden="true" /></small></button>
        <button type="button" role="menuitem" data-section="direction" :disabled="view.sort==='manual' || view.sort==='followUp'" @click="orderSection('direction')"><span><i class="ri-arrow-up-down-line" aria-hidden="true" /> 顺序</span><small>{{ view.sort==='manual' ? '—' : view.sort==='followUp' ? '最久优先' : directions[view.direction] }} <i class="ri-arrow-right-s-line" aria-hidden="true" /></small></button>
      </template>
      <template v-else>
        <button type="button" role="menuitem" class="order-back" @click="orderSection(null,orderPage)"><span><i class="ri-arrow-left-s-line" aria-hidden="true" /> {{ {group:'分组',sort:'排序',direction:'顺序'}[orderPage] }}</span></button>
        <template v-if="orderPage==='group'">
          <button v-for="(label,key) in TODO_GROUPS" :key="key" type="button" role="menuitemradio" :aria-checked="view.group===key" @click="chooseOrder({group:key})">{{ label }}<i v-if="view.group===key" class="ri-check-line" aria-hidden="true" /></button>
        </template>
        <template v-else-if="orderPage==='sort'">
          <button v-for="(label,key) in TODO_SORTS" :key="key" type="button" role="menuitemradio" :aria-checked="view.sort===key" @click="chooseOrder({sort:key,direction:key==='priority'?'desc':'asc'})">{{ label }}<i v-if="view.sort===key" class="ri-check-line" aria-hidden="true" /></button>
        </template>
        <template v-else>
          <button v-for="(label,key) in directions" :key="key" type="button" role="menuitemradio" :aria-checked="view.direction===key" @click="chooseOrder({direction:key})">{{ label }}<i v-if="view.direction===key" class="ri-check-line" aria-hidden="true" /></button>
        </template>
      </template>
    </div>
  </CellMenu>

  <SettingsDialogShell v-if="settingsOpen" title="显示设置" icon="ri-settings-4-line" width="520px" height="auto" @close="settingsOpen=false">
    <div class="display-settings">
      <label class="setting-row"><span>日期显示为</span><select aria-label="日期显示为" :value="display.date" @change="emit('display',{date:($event.target as HTMLSelectElement).value as TodoDisplaySettings['date']})"><option value="time">任务时间</option><option value="countdown">倒数日</option></select></label>
      <fieldset class="setting-row detail-settings">
        <legend>任务详情样式</legend>
        <div class="detail-choices">
          <label v-for="(label,key) in {sidebar:'侧边栏',popup:'弹窗'}" :key="key">
            <span class="detail-preview" :class="key" aria-hidden="true"><span></span><span></span></span>
            <span><input type="radio" name="todo-detail-style" :checked="display.detail===key" @change="emit('display',{detail:key})" /> {{ label }}</span>
          </label>
        </div>
      </fieldset>
      <div class="setting-row"><div><span id="todo-view-sync-label">视图跨设备同步</span><p>关闭后，可在不同浏览器和设备上分别使用各自的视图。</p></div>
        <button class="switch" type="button" role="switch" aria-labelledby="todo-view-sync-label" :aria-checked="display.sync" @click="emit('display',{sync:!display.sync})"><span /></button>
      </div>
      <p v-if="syncError" class="sync-error" role="status">{{ syncError }} <button type="button" @click="emit('retry')">重试同步</button></p>
    </div>
    <template #footer><WaoButton variant="primary" @click="settingsOpen=false">完成</WaoButton></template>
  </SettingsDialogShell>
</template>

<style scoped>
.view-controls { display:flex; margin-inline-start:auto; gap:var(--wao-space-1); }
.control { width:36px; min-height:36px; padding:0; border:0; border-radius:var(--wao-radius-control); background:transparent; color:var(--wao-text-2); font:inherit; cursor:pointer; }
.control:hover,.control[aria-expanded=true] { background:var(--wao-bg-hover); color:var(--wao-primary-text); }
.control:disabled { opacity:.5; cursor:wait; }
.control i { font-size:var(--wao-font-card-title); }
.view-trigger.control { display:inline-flex; align-items:center; justify-content:center; gap:var(--wao-space-1); width:auto; padding-inline:var(--wao-space-1); border:1px solid var(--wao-line-control); white-space:nowrap; }
.view-trigger[aria-expanded=true] { border-color:var(--wao-primary-line); background:var(--wao-primary-soft); color:var(--wao-primary-text); }
:global(.cell-menu.todo-view-menu) { box-sizing:border-box; padding:var(--wao-space-1); border-radius:var(--wao-radius-card); max-height:calc(100dvh - 16px); }
.menu-caption { display:block; padding:0 var(--wao-space-1) var(--wao-space-1); color:var(--wao-text-3); font-size:var(--wao-font-help); }
.view-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:calc(var(--wao-space-1) / 2); }
.todo-view-menu .view-grid .view-tile,.todo-view-menu .view-options-list button { display:flex; align-items:center; gap:var(--wao-space-1); border-radius:var(--wao-radius-control); color:var(--wao-text-2); font:inherit; cursor:pointer; }
.todo-view-menu .view-grid .view-tile { flex-direction:column; justify-content:center; gap:2px; min-height:56px; padding:4px; border:1px solid var(--wao-line); background:var(--wao-bg-sub); font-size:var(--wao-font-help); }
.todo-view-menu .view-grid .view-tile > i { font-size:var(--wao-font-section); }
.todo-view-menu .view-grid .quadrant-tile { grid-column:1 / -1; flex-direction:row; justify-content:flex-start; gap:var(--wao-space-1); min-height:40px; padding-inline:var(--wao-space-1); font-size:var(--wao-font-body); }
.todo-view-menu .view-grid .quadrant-tile > i:first-child { display:grid; place-items:center; width:26px; height:26px; border-radius:var(--wao-radius-control); background:var(--wao-primary-soft); color:var(--wao-primary-text); }
.tile-check,.settings-arrow,.option-switch { margin-inline-start:auto; }
.todo-view-menu .view-grid .view-tile:hover,.todo-view-menu .view-options-list button:hover { background:var(--wao-bg-hover); }
.todo-view-menu .view-grid .view-tile[aria-checked=true] { border-color:var(--wao-primary-line); background:var(--wao-primary-soft); color:var(--wao-primary-text); font-weight:var(--wao-weight-heading); }
.view-options-list { border-top:1px solid var(--wao-line); margin-top:var(--wao-space-1); padding-top:4px; }
.todo-view-menu .view-options-list button { width:100%; min-height:34px; padding:4px var(--wao-space-1); border:0; background:transparent; text-align:start; }
.option-switch { display:flex; align-items:center; flex:none; width:26px; height:16px; padding:2px; border-radius:var(--wao-radius-pill); background:var(--wao-line-control); }
.option-switch::before { content:""; width:12px; height:12px; border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); }
[aria-checked=true] > .option-switch { justify-content:flex-end; background:var(--wao-primary); }
[aria-checked=true] > .option-switch::before { background:var(--wao-on-primary); }
.order-panel button { display:flex; width:100%; justify-content:space-between; align-items:center; min-height:34px; padding:6px 8px; border:0; background:transparent; border-radius:var(--wao-radius-control); color:var(--wao-text); font:inherit; text-align:left; cursor:pointer; }
.order-panel button:hover,.order-panel button:focus-visible { background:var(--wao-bg-hover); }
.order-panel button[aria-checked=true] { color:var(--wao-primary-text); }
.order-panel button:disabled { color:var(--wao-text-weak); cursor:default; }
.order-panel small,.order-back { color:var(--wao-text-3); font-size:var(--wao-font-help); }
.display-settings { display:grid; gap:var(--wao-space-2); padding:var(--wao-space-2) var(--wao-space-3); }
.setting-row { display:flex; align-items:center; justify-content:space-between; gap:var(--wao-space-2); border:0; margin:0; padding:var(--wao-space-2); border-radius:var(--wao-radius-card); background:var(--wao-bg-sub); color:var(--wao-text); font-size:var(--wao-font-body); }
.setting-row p { margin:4px 0 0; color:var(--wao-text-3); font-size:var(--wao-font-help); }
.setting-row select { min-height:36px; max-width:100%; padding:0 var(--wao-space-1); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-text); font:inherit; }
.detail-settings { display:block; min-inline-size:0; }
.detail-settings legend { float:left; width:100%; padding:0 0 var(--wao-space-2); }
.detail-choices { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--wao-space-2); clear:both; }
.detail-choices label { display:grid; gap:var(--wao-space-1); text-align:center; cursor:pointer; }
.detail-choices input { accent-color:var(--wao-primary); }
.detail-preview { position:relative; display:block; min-height:74px; background:var(--wao-bg-card); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); }
.detail-preview span:first-child { position:absolute; inset:12% 44% 12% 14%; background:repeating-linear-gradient(to bottom,var(--wao-line) 0 3px,transparent 3px 11px); }
.detail-preview span:last-child { position:absolute; inset:6% 4% 6% 58%; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); background:var(--wao-primary-soft); }
.detail-preview.popup span:last-child { inset:21% 22%; box-shadow:var(--wao-shadow-pop); }
.switch { display:flex; align-items:center; flex:none; width:36px; height:21px; padding:2px; border:0; border-radius:var(--wao-radius-pill); background:var(--wao-text-3); cursor:pointer; }
.switch[aria-checked=true] { justify-content:flex-end; background:var(--wao-primary); }
.switch span { width:17px; height:17px; border-radius:50%; background:var(--wao-on-primary); }
.sync-error { margin:0; color:var(--wao-danger-strong); font-size:var(--wao-font-help); }
button:focus-visible,select:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
@media(pointer:coarse) { .control { width:44px; min-height:44px; } .order-panel button,.todo-view-menu .view-grid .quadrant-tile,.todo-view-menu .view-options-list button { min-height:44px; } }
</style>
