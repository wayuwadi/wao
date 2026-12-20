<script setup lang="ts">
import { toast } from '@/composables/toast'
import { recapDocument } from '@/utils/noteVisualRecap'
import recapExample from '@/data/design/noteRecapExample.html?raw'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import { DOCUMENT_EDITOR_FEATURES } from '@/config/documentEditor'
const imageExample = '\n\n![图片交互示例](/companions/painter.png "wao-image-size:240xauto;align=center;border=2,dashed,auto")\n\n选中图片可从四边或四角等比例缩放，也可设置边框、对齐与原尺寸。方向键微调，Shift 加速，Esc 取消拖动。'
const unifiedExample = ref('<div data-columns="2"><section data-column><p>左栏：整理想法</p></section><section data-column><p>右栏：补充资料</p></section></div>\n\n[示例链接](https://example.com)\n\n| 内容 | 状态 |\n| --- | --- |\n| 统一编辑体验 | 验证中 |')
import FocusDial from '@/components/focus/FocusDial.vue'
unifiedExample.value += imageExample
import DateCounterCard from '@/components/routines/DateCounterCard.vue'
import { newRoutine } from '@/api/personalRoutines'
const sampleDate={...newRoutine('countdown','2026-12-31'),name:'迎接新年 · 示例',emoji:'🎉',color:'pink',style:'outline'}
const sampleDateSummary={id:sampleDate.id,occurrence:'2026-12-31',days:30,lunarLabel:'',age:null,total:0,monthCount:0,monthRate:0,streak:0,bestStreak:0,streakUnit:'天',weekCount:0,scheduledDates:[]}
const codeExample = ref('```sql\n-- 示例数据，不连接数据库\nSELECT name, COUNT(*) AS total\nFROM demo_orders\nWHERE status = \'ready\'\nGROUP BY name;\n```')
const clipboardExample = ref('- demo.fact_sales 新增goods_type\n\n1. dws\\demo\\fact_sales.py\n2. ads\\demo\\fact_sales.py\n\nhttps://example.com/docs?field=goods_type')
const typographyExample = '# 阅读标题\n\n正文以 16px 阅读字号展示。\n\n## 二级小节\n\n标题随正文同比缩放。\n\n### 三级小节\n\n层级保持清楚，不会小于正文。'
import ProjectSubtaskControls from '@/components/ui/ProjectSubtaskControls.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
const samplePaneWidth = ref(236)
const demoShowSubs = ref(true), demoShowDone = ref(false), demoCollapsed = ref(false)
import WaoLogo from '@/components/WaoLogo.vue'
import ChatMessageCard from '@/components/chat/ChatMessageCard.vue'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { personalNavigationIcon } from '@/config/navigationIcons'
const messageArtwork = personalNavigationIcon('communication')
const todoArtwork = personalNavigationIcon('todo')
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SaveHint from '@/components/ui/SaveHint.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoPagination from '@/components/ui/WaoPagination.vue'
const examplePage = ref(5)
import DataLoadStatus from '@/components/ui/DataLoadStatus.vue'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import type { ConfirmAction } from '@/composables/confirmAction'
import SettingsSearch from '@/components/settings/SettingsSearch.vue'
import type { DataDomain, DataLoadState } from '@/stores/data'
import { DATA_DOMAIN_LABELS } from '@/utils/pageDataDomains'
const demoConfirmation = ref<ConfirmAction | null>(null)
const demoDomainStates = ref(Object.fromEntries(Object.keys(DATA_DOMAIN_LABELS).map(domain => [domain, domain === 'docs' || domain === 'files' ? 'error' : 'loaded'])) as Record<DataDomain, DataLoadState>)
const demoRecoveringDomains = new Set<DataDomain>(['docs'])
function showConfirmExample() {
  let attempt = 0
  demoConfirmation.value = { title: '删除示例文件', description: '这是合成演示，不会删除任何真实文件。第一次操作演示网络失败，重试后完成。', run: async () => {
    if (++attempt === 1) throw new Error('演示：网络暂不可用，示例文件仍保留，请重试。')
    feedback.value = '确认流程演示完成，没有删除真实文件。'
  } }
}
import TodoDayLayout from '@/components/todo/TodoDayLayout.vue'
import TodoTaskChecklist from '@/components/todo/TodoTaskChecklist.vue'
import TaskCommentPreview from '@/components/task/TaskCommentPreview.vue'
import TaskDetailLayout from '@/components/task/TaskDetailLayout.vue'
import CellMenu from '@/components/task/CellMenu.vue'
import TaskDueDate from '@/components/task/TaskDueDate.vue'
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'
import TaskLabelChoices from '@/components/task/TaskLabelChoices.vue'
import TaskCaptureFields from '@/components/task/TaskCaptureFields.vue'
import TodoAppearance from '@/components/todo/TodoAppearance.vue'
import type { TodoPalette } from '@/utils/todoAppearance'
const todoPaletteExample = ref<TodoPalette>('turquoise')
import { emptyCapture } from '@/utils/taskCapture'
const captureExampleTitle = ref('明天下午三点整理阅读笔记')
const captureExample = ref(emptyCapture())
const captureExampleProjects = [{ id: 'design-reading', name: '阅读计划 · 示例' }, { id: 'design-life', name: '生活安排 · 示例' }]
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import TaskProgressCircle from '@/components/task/TaskProgressCircle.vue'
import { TASK_MENU_STATUSES } from '@/utils/projectStatusPresentation'
const statusExample = ref<(typeof TASK_MENU_STATUSES)[number]['status']>('待办')
const deadlineExample = ref('2026-10-20')
const taskMenuExample = ref<InstanceType<typeof ContextActionMenu>>()
function showTaskMenuExample(event:MouseEvent) {
 void taskMenuExample.value?.openAt(event,'演示任务',[
  {id:'today',label:'今天',icon:'ri-sun-line',quickGroup:'日期',run:()=>{deadlineExample.value='2026-10-28'}},
  {id:'tomorrow',label:'明天',icon:'ri-sun-foggy-line',quickGroup:'日期',run:()=>{deadlineExample.value='2026-10-29'}},
  {id:'clear',label:'清除日期',icon:'ri-calendar-close-line',quickGroup:'日期',run:()=>{deadlineExample.value=''}},
  {id:'priority',label:'P1 · 高优先级',icon:'ri-flag-fill',quickGroup:'优先级',run:()=>{feedback.value='演示优先级已选择，不保存账号'}},
  ...TASK_MENU_STATUSES.map(({status,label,icon})=>({
    id:'status-'+status, label, icon, quickGroup:'状态',
    checked:statusExample.value===status, run:()=>{statusExample.value=status;feedback.value='演示状态已切换为'+label},
  })),
  {id:'complete',label:'完成任务',icon:'ri-checkbox-circle-line',run:()=>{feedback.value='演示完成操作，不修改真实任务'}},
  {id:'child',label:'添加子任务',icon:'ri-node-tree',run:()=>{feedback.value='演示子任务入口，不创建真实任务'}},
 ],event.currentTarget as HTMLElement)
}
import NoteReadingImages from '@/components/notes/NoteReadingImages.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import ProjectSettingsLayout, { type ProjectSettingsTab } from '@/components/ui/ProjectSettingsLayout.vue'
import ProjectSettingsPreview from '@/components/ui/ProjectSettingsPreview.vue'
import AiSettingsLayout from '@/components/ui/AiSettingsLayout.vue'
import AiSettingsToggleRow from '@/components/ui/AiSettingsToggleRow.vue'
import AiPromptEditor from '@/components/ui/AiPromptEditor.vue'
import AiSettingsSaveStatus from '@/components/ui/AiSettingsSaveStatus.vue'
import identity from '@/config/brandIdentity.json'
import { useTheme } from '@/composables/theme'

const { effective } = useTheme()
const previewTheme = ref<'system' | 'light' | 'dark'>('system')
const theme = computed(() =>
  previewTheme.value === 'system' ? effective.value : previewTheme.value,
)
const root = ref<HTMLElement>()
const sections = [
  { id: 'base', label: '基础样式', icon: 'ri-palette-line' },
  { id: 'components', label: '卡片与控件', icon: 'ri-layout-grid-line' },
  { id: 'dialogs', label: '弹窗与浮层', icon: 'ri-window-line' },
  { id: 'task-detail', label: '任务详情', icon: 'ri-list-check-3' },
  { id: 'states', label: '状态与反馈', icon: 'ri-checkbox-circle-line' },
  { id: 'engineering', label: '开发参考', icon: 'ri-code-s-slash-line' },
] as const
const active = ref<string>('base')
const todoExampleSubs = ref([{ id: 'read', text: '看清今天要做的事', done: false }, { id: 'align', text: '确认下一步安排', done: false }])
function toggleTodoExample(id: string) {
  const sub = todoExampleSubs.value.find(item => item.id === id)
  if (sub) sub.done = !sub.done
  feedback.value = '仅改变清单示例，没有保存到账号。'
}
const colors = [
  { name: '消息 · 紫罗兰', token: '--wao-im-violet', use: '草图消息卡片' },
  { name: '消息 · 冰川', token: '--wao-im-ice', use: '喝水消息特效' },
  { name: '品牌识别', token: '', value: identity.primary, use: '标识与轻量签名' },
  { name: '主操作', token: '--wao-primary', use: '保存、选中与焦点' },
  { name: '轻强调', token: '--wao-primary-soft', use: '选中项与提示底色' },
  { name: '内容表面', token: '--wao-bg-card', use: '正文与卡片' },
  { name: '辅助分区', token: '--wao-bg-sub', use: '侧栏与弱分组' },
]
const tokenValues = ref<Record<string, string>>({})
async function readTokens() {
  await nextTick()
  if (!root.value) return
  const style = getComputedStyle(root.value)
  tokenValues.value = Object.fromEntries(
    colors
      .filter((item) => item.token)
      .map((item) => [item.token, style.getPropertyValue(item.token).trim()]),
  )
}
watch(theme, readTokens)
onMounted(readTokens)
const sampleTitle = ref('给一个念头留个位置')
const projectDemoTab = ref<ProjectSettingsTab>('basic')
const projectDemoName = ref('阅读计划（演示）')
const projectDemoVisible = ref('show')
const sampleError = ref('')
const feedback = ref('')
const cardExample = ref('')
const messageCards = [
  { kind: 'note', hideHeading: true, context: '发送时的副本', action: '查看全文',
    excerpt: '从桥下出发，沿途记下三种颜色。回到工作室，把它们拼成一张明信片。' },
  { kind: 'task', title: '确认二层展厅的布展时间', action: '打开待办',
    fields: [{ label: '当前状态', value: '进行中' }, { label: '截止日期', value: '2026-12-18' }] },
  { kind: 'event', title: '周末工作坊', action: '打开日历',
    fields: [{ label: '日期', value: '2026-12-19' }] },
  { kind: 'drawing', title: '展厅动线与布置草图', action: '查看草图' },
  { kind: 'web', title: '微信输入法 · 录音分享', icon: 'ri-mic-line', context: 'r.qq.com', action: '预览',
    excerpt: '工作坊录音 · 现场收音与剪辑讨论' },
] satisfies InstanceType<typeof ChatMessageCard>['$props'][]

type State = 'loading' | 'empty' | 'draft' | 'saving' | 'saved' | 'error' | 'conflict'
const states: { id: State; label: string; title: string; description: string; icon: string }[] = [
  {
    id: 'loading',
    label: '加载中',
    title: '',
    description: '',
    icon: '',
  },
  {
    id: 'empty',
    label: '空数据',
    title: '这里还没有内容。',
    description: '给一个明确的开始，不把读取失败当成空数据。',
    icon: 'ri-file-add-line',
  },
  {
    id: 'draft',
    label: '草稿',
    title: '还没写完，也没关系。',
    description: '业务页面应保留本地输入，切换设置项不丢失草稿。',
    icon: 'ri-edit-circle-line',
  },
  {
    id: 'saving',
    label: '保存中',
    title: '正在演示保存…',
    description: '防止重复提交，当前输入保持可见。',
    icon: 'ri-loader-4-line',
  },
  {
    id: 'saved',
    label: '已保存',
    title: '这一点，留下来了。',
    description: '这是状态演示；没有写入账号或服务器。',
    icon: 'ri-checkbox-circle-line',
  },
  {
    id: 'error',
    label: '失败重试',
    title: '这次还没有保存成功。',
    description: '在原位置说明原因，保留输入并提供重试。',
    icon: 'ri-error-warning-line',
  },
  {
    id: 'conflict',
    label: '版本冲突',
    title: '账号里的内容有了变化。',
    description: '业务页面需展示双方版本，由你选择；不静默覆盖草稿。',
    icon: 'ri-git-branch-line',
  },
]
const stateId = ref<State>('draft')
const state = computed(() => states.find((item) => item.id === stateId.value)!)
const timer = ref<ReturnType<typeof setTimeout>>()
function setState(id: State) {
  clearTimeout(timer.value)
  stateId.value = id
}
function retry() {
  setState('saving')
  timer.value = setTimeout(() => {
    stateId.value = 'saved'
  }, 700)
}

const dialogTypes = [
  { id: 'confirm', label: '短确认', size: '420–480px', description: '只展示需要决定的内容。' },
  {
    id: 'form',
    label: '普通表单',
    size: '640–760px',
    description: '短表单随内容增长，保存栏清楚可见。',
  },
  {
    id: 'settings',
    label: '复杂设置',
    size: '约 1000px',
    description: '分项导航、独立滚动与固定保存栏。',
  },
] as const
const dialog = ref<'confirm' | 'form' | 'settings' | null>(null)
const longTitlePreview = ref(false)
const longPreviewTitle = '预览 ' + '关于下一阶段工作安排与阅读资料的完整名称演示'.repeat(10)
const settingSection = ref('expression')
const settingItems = [
  { id: 'expression', label: '表达偏好', icon: 'ri-quill-pen-line' },
  { id: 'automation', label: '自动处理', icon: 'ri-magic-line' },
  { id: 'thinking', label: '思考洞察', icon: 'ri-lightbulb-line' },
  { id: 'thinking-style', label: '思考图样式', icon: 'ri-palette-line' },
]
const thinkingDemo = ref({ thinking: '', style: '' })
const defaultPrompt = '保留我的语气和事实，让表达更清楚，不为我补写经历。'
const prompt = ref(defaultPrompt)
const automatic = ref(true)
const formTitle = ref('留一点空白，再开始。')
const dirty = ref(false)
const saving = ref(false)
const saveText = ref('演示内容 · 未写入账号')
let saveTimer: ReturnType<typeof setTimeout> | undefined
function edit() {
  clearTimeout(saveTimer)
  saving.value = false
  dirty.value = true
  saveText.value = '演示草稿 · 仅保留在本页'
}
watch([prompt, automatic, formTitle], edit)
function saveDemo() {
  if (saving.value) return
  saving.value = true
  saveText.value = '正在演示保存…'
  saveTimer = setTimeout(() => {
    saving.value = false
    dirty.value = false
    saveText.value = '演示已保存 · 未写入账号'
  }, 700)
}
onBeforeUnmount(() => {
  clearTimeout(timer.value)
  clearTimeout(saveTimer)
})
const repository = 'https://github.com/wayuwadi/wao/blob/main/'
const detailDemoDescription = ref('先说明背景、目标与边界，再把具体执行拆成子任务。\n\n'+ '这里是长描述演示，切换分区不会清空正在输入的文字。\n'.repeat(16))
const detailDemoSubtasks = ref([
  { title: '确认目标与验收标准', done: true },
  { title: '完成第一步并留下证据', done: false },
  { title: '邀请伙伴验证结果', done: false },
])
const detailDemoComment = ref('')
const progressExample = [
  { who: '演示成员', time: '2026-10-28T09:00:00+08:00', text: '已确认验收范围。' },
  { who: '演示成员', time: '2026-10-29T14:00:00+08:00', text: '已完成联调，等明天的回归结果。' },
  { who: '演示成员', time: '2026-10-30T11:30:00+08:00', text: '回归通过，已安排发布。' },
]
const detailLabelAnchor = ref<HTMLButtonElement | null>(null)
const detailLabelInput = ref<HTMLInputElement | null>(null)
const detailLabelsOpen = ref(false)
const sampleAnchor = ref<HTMLElement>()
function toggleSample(event: MouseEvent) {
  sampleAnchor.value = sampleAnchor.value ? undefined : event.currentTarget as HTMLElement
}
const detailLabels = ref(['验收'])
const demoTagQuery = ref('')
const demoTags = ref(['验收', '设计', '周会', '联调', '回访'])
function toggleDemoTag(tag: string) {
  if (!tag) return
  if (!demoTags.value.includes(tag)) demoTags.value.push(tag)
  detailLabels.value = detailLabels.value.includes(tag) ? detailLabels.value.filter(t => t !== tag) : [...detailLabels.value, tag]
  demoTagQuery.value = ''
}
</script>

<template>
  <main ref="root" class="design-reference" :data-wao-theme="theme" :style="{ colorScheme: theme }">
    <header class="reference-header">
      <div class="reference-signature">
        <WaoLogo wordmark tone="current" /><span class="reference-title">设计参考</span>
      </div>
      <div class="header-actions">
        <a href="/settings?tab=about">关于 WAO</a
        ><label class="theme-picker"
          >预览主题<select v-model="previewTheme" aria-label="预览主题">
            <option value="system">跟随系统</option>
            <option value="light">浅色</option>
            <option value="dark">深色</option>
          </select></label
        >
      </div>
    </header>
    <div class="reference-layout">
      <aside class="reference-sidebar">
        <p>界面的共同语言</p>
        <nav aria-label="设计参考分类">
          <button
            v-for="item in sections"
            :key="item.id"
            type="button"
            :aria-pressed="active === item.id"
            aria-controls="reference-content"
            @click="active = item.id"
          >
            <i :class="item.icon" aria-hidden="true"></i>{{ item.label }}
          </button>
        </nav>
        <div class="sidebar-note">
          <strong>留白线框</strong><span>浅底分区 · 浮层阴影</span><span>规范 1.2 · 2026.10</span>
        </div>
      </aside>
      <div id="reference-content" class="reference-content">
        <template v-if="active === 'base'">
          <div class="section-heading">
            <small>FOUNDATIONS</small>
            <h1>轻盈，有秩序。</h1>
            <p>蓝紫强调 · 清楚的文字 · 细线分隔 · 克制的圆角</p>
          </div>
          <section class="reference-section"><h2>小记 · 图文整理</h2><p>合成样例，只验证排版；不读取小记或调用模型。</p><iframe title="图文整理合成示例" sandbox="" referrerpolicy="no-referrer" :srcdoc="recapDocument(recapExample, theme === 'dark')" class="recap-example" /></section>
          <section class="reference-section">
            <h2>代码块 · 示例数据</h2>
            <p>输入 /代码 或 /code 插入代码块，可选择语言、复制与自动换行。</p>
            <MarkdownEditor v-model="codeExample" slash-commands />
          </section>
          <section class="reference-section"><h2>番茄专注 · 示例数据</h2><p>计时盘在准备、运行、暂停与结束时保持相同大小和位置；任务选择使用浮层，右侧笔记、概览和最近五条记录使用固定分区。窄屏顺序叠放。示例不启动计时或保存小记。</p><FocusDial time="18:42" :progress="25" label="一次只做一件事" /></section>
          <section class="reference-section"><h2>倒数日 · 示例数据</h2><p>日期卡片复用主题颜色、简洁/浅底/描边样式；示例不创建提醒。</p><DateCounterCard :item="sampleDate" :summary="sampleDateSummary" /></section>
          <section class="reference-section clipboard-example">
            <h2>复制与链接 · 示例数据</h2>
            <p>普通复制保留文字与路径；粘贴完整网址后可单击打开。</p>
            <MarkdownEditor v-model="clipboardExample" slash-commands />
            <h3>小记、文档与任务标签</h3>
            <p>同名标签在筛选、目录、正文和任务详情中使用相同颜色。小记卡片悬停或聚焦时显示编辑和更多，触屏直接显示这两个入口。</p>
            <div class="density-examples">
              <TaskLabelChip v-for="tag in ['阅读', '设计', '工作']" :key="tag" :tag="tag" />
            </div>
            <h3>统一文档编辑</h3>
            <p>知识库、小记和任务详情共用编辑器与 / 菜单。知识库桌面端默认展开格式栏，小记新建区只展示常用插入工具。插入菜单可搜索，方向键选择、Enter 插入、Esc 关闭；工具栏支持左右方向键。Ctrl/⌘ + F 查找正文，Enter / Shift + Enter 前后定位，全部替换可一次撤销。两栏点 + 添加第三栏；单击链接编辑，Ctrl/⌘ + 点击打开；Ctrl/⌘ + K 插入链接。表格内用 Tab 切换单元格，右键或选中多个单元格可操作行列。本区使用合成内容，不保存到账号。</p>
            <MarkdownEditor v-model="unifiedExample" v-bind="DOCUMENT_EDITOR_FEATURES" />
          </section>
        <section class="reference-section">
            <h3>可调侧栏 · 演示</h3>
            <div class="resize-example" :style="{ width: `${samplePaneWidth}px` }">
              拖动右边缘调整宽度
              <PaneResizeHandle label="演示侧栏宽度" storage-key="wao:design:resize-example" :default-width="236" @resize="samplePaneWidth = $event" />
            </div>
          </section>
          <section class="reference-section">
            <div class="section-title">
              <h2>颜色与层级</h2>
              <span>品牌色与操作色，各有用途</span>
            </div>
            <div class="color-grid">
              <div v-for="color in colors" :key="color.name" class="color-item">
                <div
                  class="color-swatch"
                  :style="{ background: color.token ? `var(${color.token})` : color.value }"
                ></div>
                <strong>{{ color.name }}</strong
                ><code>{{ color.token ? tokenValues[color.token] : color.value }}</code>
                <p>{{ color.use }}</p>
              </div>
            </div>
            <div class="semantic-colors">
              <span class="success">成功</span><span class="warning">待处理</span
              ><span class="danger">失败</span><span>辅助信息</span>
            </div>
          </section>
          <div class="two-columns">
            <section class="reference-section">
              <h2>文字与留白</h2>
              <span class="eyebrow">阅读优先</span>
              <h3 class="type-example">给一个念头留个位置</h3>
              <p class="section-type-example">小节标题 · 清楚区分内容</p>
              <p class="card-type-example">卡片标题 · 一段具体的记录</p>
              <p class="body-example">随手写下来，稍后再慢慢整理。</p>
              <p>草稿状态、筛选结果与阅读元信息使用辅助文字色，在明暗背景上保持清晰可读；禁用控件单独弱化。</p>
              <p>四象限任务标题与项目单行排列，长标题省略并提供完整提示；保存失败允许展开重试。项目拖拽的浅底表示移为子任务，行边缘插入线表示前后排序，更多菜单保留键盘入口。</p>
              <p class="help-type-example">说明 13px · 需要读懂的操作提示</p>
              <p class="measurements">页面 22（手机 20）· 小节与卡片 16 · 正文 14 · 说明 13 · 元信息 12</p>
              <div class="reading-type-example" aria-label="阅读字号与标题层级示例">
                <MarkdownEditor :model-value="typographyExample" readonly bare allow-h1 :min-height="0" />
              </div>
              <div class="spacing-examples">
                <div v-for="(space, index) in [8, 16, 24, 32]" :key="space">
                  <i :style="{ width: `var(--wao-space-${index + 1})` }"></i
                  ><span>{{ space }}</span>
                </div>
              </div>
              <p>建议间距档位 · 8 / 16 / 24 / 32px</p>
            </section>
            <section class="reference-section">
              <h2>线条与轮廓</h2>
              <div class="outline-row">
                <span>
                  <WaoActionIcon icon="ri-folder-open-line" tone="warning" />
                  <WaoActionIcon icon="ri-file-add-line" tone="accent" />
                  <WaoActionIcon icon="ri-table-line" tone="success" />
                  <WaoActionIcon icon="ri-search-line" />
                </span>
                <small>文件夹、文档、表格与搜索</small>
              </div>
              <div class="outline-row">
                <span
                  ><i class="ri-quill-pen-line" aria-hidden="true"></i
                  ><i class="ri-checkbox-circle-line" aria-hidden="true"></i
                  ><i class="ri-settings-3-line" aria-hidden="true"></i></span
                ><small>线性图标 · 16–20px</small>
              </div>
              <div class="outline-row">
                <span>
                  <WaoActionIcon icon="ri-chat-voice-fill" v-bind="messageArtwork ?? {}" tone="accent" variant="tile" :selected="false" />
                  <WaoActionIcon icon="ri-chat-voice-fill" v-bind="messageArtwork ?? {}" tone="accent" variant="tile" :selected="true" />
                  <WaoActionIcon icon="ri-task-fill" v-bind="todoArtwork ?? {}" tone="success" variant="tile" :selected="false" />
                  <WaoActionIcon icon="ri-task-fill" v-bind="todoArtwork ?? {}" tone="success" variant="tile" :selected="true" />
                </span>
                <small>菜单图标 · 未选中与选中</small>
                <p>侧栏展开时名称在图标右侧，收起时移到图标下方。点击左上角 WAO 标志返回首页。</p>
              </div>
              <WaoCard><span>内容卡片</span><small>1px · 12px 圆角</small></WaoCard
              ><WaoField label="输入与按钮"
                ><template #default="field"
                  ><input :id="field.id" readonly value="1px 细线 · 8px 圆角" /></template
              ></WaoField>
              <p>静态卡片轻线框；菜单、浮层和弹窗承担阴影。</p>
            </section>
          </div>
        </template>

        <template v-else-if="active === 'components'">
          <div class="section-heading">
            <small>COMPONENTS</small>
            <h1>轻重分明，内容先行。</h1>
            <p>线框用于独立内容，浅底用于弱分区。下面均为示例。</p>
          </div>
          <section class="reference-section">
            <h2>卡片与分区</h2>
            <div class="card-grid">
              <WaoCard padding="roomy"
                ><span class="eyebrow">随手记录 · 示例</span>
                <h3>一个念头，也值得留下。</h3>
                <p>先记下来，慢慢再说。不需要现在就把它整理完整。</p>
                <WaoButton
                  variant="ghost"
                  @click="feedback = '示例操作已触发，没有打开或修改真实小记。'"
                  >继续编辑
                  <i class="ri-arrow-right-up-line" aria-hidden="true"></i></WaoButton></WaoCard
              ><WaoCard padding="roomy"
                ><span class="eyebrow">清楚安排 · 示例</span>
                <h3>这一步，也值得开心。</h3>
                <p>用清楚的文字和轻量边界，保留对内容的关注。</p>
                <span class="example-tag success">一步步来</span></WaoCard
              ><WaoCard variant="soft" padding="roomy"
                ><span class="eyebrow">浅底说明 · 示例</span>
                <h3>歇一会儿，没关系。</h3>
                <p>说明需要被看见，也可以轻一点。不叠加强阴影。</p></WaoCard
              >
            </div>
          </section>
          <section class="reference-section">
            <h2>聊天卡片 · 示例</h2>
            <div class="message-card-examples">
              <ChatMessageCard v-for="card in messageCards" :key="card.kind" v-bind="card" @preview="cardExample = card.title || card.excerpt || '小记'" />
            </div>
            <SettingsDialogShell v-if="cardExample" :title="cardExample" :theme="theme" width="420px"
              height="auto" appearance="compact" @close="cardExample = ''">
              <p>这是聊天卡片示例，内容仅用于预览。</p>
            </SettingsDialogShell>
          </section>
          <section class="reference-section">
            <h2>主清单与日常区</h2>
            <p>未完成子事项默认展开，仍在推进的任务直接可见，已完成内容按需回看。每日固定和随手记收在侧边，默认不展开，按需打开；窄屏入口横排，沿用页面滚动。以下为布局示例。</p>
            <TodoDayLayout primary-label="主清单布局示例" secondary-label="日常区布局示例" :routine-remaining="3" routine-count-state="ready" :note-count="2">
              <section aria-label="任务清单示例"><h3>今日安排 · 示例</h3><p>一件要做的事，清楚放在前面。</p><TodoTaskChecklist task-id="design-todo" :subs="todoExampleSubs" @toggle="toggleTodoExample" /><WaoButton variant="ghost" @click="feedback = '记进展与任务详情位于任务更多菜单；本示例没有修改真实任务。'">更多操作示例</WaoButton></section>
              <template #routine><WaoCard><h3>每日固定 · 示例</h3><p>早晨与晚上的日常事项。</p></WaoCard></template>
              <template #notes><WaoCard><h3>随手记 · 示例</h3><p>先看最近几条，需要时再展开；收起保留正在写的内容。</p></WaoCard></template>
            </TodoDayLayout>
          </section>
          <section class="reference-section">
            <h2>任务快速录入</h2>
            <p>先写任务，再展开属性；识别到的时间先预览，明确采用后才更新。以下标题、清单和字段均为本页演示。</p>
            <WaoCard>
              <WaoField v-slot="field" label="任务标题 · 示例" hint="试试明天、周五或具体日期；采用时间不会创建任务。">
                <input :id="field.id" v-model="captureExampleTitle" :aria-describedby="field.describedBy" />
              </WaoField>
              <TaskCaptureFields v-model="captureExample" :title="captureExampleTitle" :projects="captureExampleProjects" @title="captureExampleTitle = $event" />
              <WaoButton variant="ghost" @click="captureExample = emptyCapture(); captureExampleTitle = '明天下午三点整理阅读笔记'">恢复演示</WaoButton>
            </WaoCard>
          </section>
          <section class="reference-section">
            <h2>按钮层级</h2>
            <div class="button-examples">
              <WaoButton variant="primary" @click="feedback = '主操作演示，没有写入账号。'"
                >保存</WaoButton
              ><WaoButton @click="feedback = '次操作演示。'">取消</WaoButton
              ><WaoButton variant="ghost" @click="feedback = '轻操作演示。'">了解更多</WaoButton
              ><WaoButton disabled>暂不可用</WaoButton
              ><WaoButton variant="danger" @click="feedback = '危险操作外观演示，没有删除内容。'"
                >删除示例</WaoButton
              >
            </div>
            <WaoButton variant="ghost" @click="toast('演示：优先级已修改，四象限已更新', 'ri-check-line', {duration:8000,action:{label:'撤销',run:()=>{feedback='已撤销演示操作，没有修改账号数据。'}}})">演示操作反馈与撤销</WaoButton>
            <p class="demo-feedback" role="status">
              {{ feedback || '一个操作区域通常只有一个主操作；危险动作写清楚。' }}
            </p>
          </section>
          <section class="reference-section">
            <h2>字段与校验</h2>
            <div class="two-columns">
              <WaoField label="标题示例" hint="标签始终可见，输入保留。"
                ><template #default="field"
                  ><input
                    :id="field.id"
                    v-model="sampleTitle"
                    :aria-describedby="field.describedBy" /></template></WaoField
              ><WaoField
                label="错误状态示例"
                :error="sampleError || '请输入一个标题。'"
                hint="演示输入不会保存。"
                ><template #default="field"
                  ><input
                    :id="field.id"
                    :aria-describedby="field.describedBy"
                    :aria-invalid="field.invalid"
                    placeholder="标题不能为空"
                    @input="
                      sampleError = ($event.target as HTMLInputElement).value.trim()
                        ? '这是固定的错误外观演示，输入仍保留。'
                        : ''
                    " /></template
              ></WaoField>
            </div>
          </section>
        </template>

        <template v-else-if="active === 'dialogs'">
          <div class="section-heading">
            <small>DIALOGS</small>
            <h1>把当前这一件事说清楚。</h1>
            <p>表单打开后可直接输入，优先聚焦指定字段或首个可编辑文本框。窄屏全屏，关闭后焦点返回原入口。</p>
          </div>
          <section class="reference-section">
            <h2>按内容选择弹窗</h2>
            <div class="card-grid">
              <WaoCard v-for="item in dialogTypes" :key="item.id" padding="roomy"
                ><span class="eyebrow">{{ item.size }}</span>
                <h3>{{ item.label }}</h3>
                <p>{{ item.description }}</p>
                <WaoButton @click="dialog = item.id">查看{{ item.label }}</WaoButton></WaoCard
              >
            </div>
          </section>
          <section class="reference-section">
            <h2>长资源名称</h2>
            <p>预览标题最多显示两行，完整名称保留在可展开内容中；普通表单和确认提示继续完整换行。</p>
            <WaoButton @click="longTitlePreview = true">查看长名称预览</WaoButton>
          </section>
          <section class="reference-section">
            <h2>项目设置分项</h2>
            <p>清单设置使用紧凑标题与轻量预览，成员和危险操作分项展示。以下为合成演示，不读取成员或写入账号。</p>
            <SettingsDialogShell title="项目设置示例" appearance="compact" width="760px" height="min(620px, calc(100dvh - 48px))" embedded :theme="theme">
              <div class="demo-project-settings">
              <ProjectSettingsLayout v-model="projectDemoTab" :member-count="2">
                <template #basic>
                  <div class="demo-project-fields">
                    <WaoField v-slot="field" label="清单名称"><input :id="field.id" v-model="projectDemoName" /></WaoField>
                    <WaoField v-slot="field" label="在智能清单中显示" hint="仅影响我的所有、今天、明天和最近 7 天；此清单仍可单独打开。更改后自动保存。">
                      <select :id="field.id" v-model="projectDemoVisible"><option value="show">显示所有任务</option><option value="hide">不显示</option></select>
                    </WaoField>
                    <WaoField v-slot="field" label="清单描述 / 目标"><textarea :id="field.id" rows="3" placeholder="这个清单做成了，会是什么样？" /></WaoField>
                  </div>
                </template>
                <template #members><p>示例负责人 · 负责人</p><p>示例成员 · 项目成员</p></template>
                <template #more><p>删除项目需要二次确认，失败时保留项目和输入。</p><WaoButton variant="danger" @click="feedback = '删除仅为演示，没有修改账号。'">删除示例</WaoButton></template>
              </ProjectSettingsLayout>
              <ProjectSettingsPreview :name="projectDemoName" icon="ri-stack-line" :visible="projectDemoVisible === 'show'" />
              </div>
              <template #footer><div class="demo-save-footer"><span>演示输入留在本页</span><WaoButton variant="primary" @click="feedback = '项目设置演示，没有保存到账号。'">演示保存并关闭</WaoButton></div></template>
            </SettingsDialogShell>
          </section>
          <WaoCard variant="soft"
            ><h3>一套外壳，保留各自的业务语义。</h3>
            <p>
              关闭是否保存、何时恢复默认、如何处理冲突，遵守对应功能的规则。统一外观时，输入和草稿不能被丢弃。
            </p></WaoCard
          >
          <section class="reference-section">
            <h2>浮层的边界</h2>
            <p>图片菜单使用同一套 13px 字体，名称与常用操作直接展示；精确尺寸放入展开区。长名称省略显示，完整内容通过悬浮查看。下面为图片名称示例，不写入账号。</p>
            <NoteReadingImages :images="[{ src: '/brand/wao-soft-loop-v4.svg', alt: 'image.png' }, { src: '/brand/wao-soft-loop-v4.svg', alt: '思考图（合成演示）', derived: true, sourceRev: 1, current: false, outline: '原文观察：合成记录。AI推测：待验证的关系。下一步：补充一次观察。', questions: ['哪一个条件值得单独观察？'] }]" :active="null" @question="feedback = '合成问题示例，没有打开私人会话。'" />
            <WaoButton variant="secondary" aria-haspopup="dialog" :aria-expanded="!!sampleAnchor" @click="toggleSample">打开工具浮层</WaoButton>
            <WaoPopover v-if="sampleAnchor" :anchor="sampleAnchor" align-start width="300px" aria-label="工具浮层示例" @close="sampleAnchor = undefined">
              <div class="popover-sample">
                <strong>当前内容的操作</strong>
                <span>按 Esc 返回按钮，也可以点击浮层外部关闭。</span>
              </div>
            </WaoPopover>
            <p>展开工具时，观察这行文字和上方按钮。两者都应留在原位。</p>
            <p role="status">{{ feedback }}</p>
          </section>
        </template>

        <template v-else-if="active === 'task-detail'">
          <div class="section-heading">
            <small>TASK DETAIL</small><h1>描述再长，也能找到下一步。</h1>
            <p>概览依次显示描述、子任务和评论。描述框至少高 144px，切到描述页签可以获得更大的编辑空间。「重复与提醒」收在主任务属性里。</p>
          </div>
          <p class="demonstration-note">演示数据 · 下方输入只保留在本页，不写入账号。</p>
          <TaskDueDate :due="deadlineExample" today="2026-10-28" @change="deadlineExample = $event" />
          <p class="demonstration-note">日期弹层支持清除截止日期；未完成的逾期任务同时出现在「今天」，保留原日期和延期提示。</p>
          <TaskProgressCircle :status="statusExample" priority="P2" />
          <WaoButton variant="ghost" @click="showTaskMenuExample">任务快捷菜单 · 演示</WaoButton><ContextActionMenu ref="taskMenuExample" />
          <p class="demonstration-note">今天按「已过期／今天」分组，顺延先确认当前筛选范围，失败可重试。列表标题、搜索和新增留在左栏，详情日期与正文从右栏顶部开始；打开菜单不挤动内容。原生对话框内的右键菜单跟随对话框显示，支持方向键选择和 Esc 收起。</p>
          <p class="demonstration-note">悬停任务行显示写评论图标，点击直接输入。悬停或聚焦「有评论」可预览最近三条。四象限在所点任务的对侧显示清单详情，Esc 返回。</p>
          <div class="density-examples">
            <TaskCommentPreview v-slot="{ triggerAttrs }" title="发布验收" :comments="progressExample">
              <WaoButton v-bind="triggerAttrs" variant="ghost">有评论</WaoButton>
            </TaskCommentPreview>
            <WaoButton variant="ghost" @click="detailDemoDescription = ''">空描述示例</WaoButton><WaoButton variant="ghost" @click="detailDemoDescription = '先说明背景、目标与边界，再把具体执行拆成子任务。\n\n' + '这里是长描述演示，切换分区不会清空正在输入的文字。\n'.repeat(16)">长描述示例</WaoButton></div>
          <div class="task-detail-demo">
            <div class="palette-preview" :data-todo-palette="todoPaletteExample"><TodoAppearance v-model="todoPaletteExample" /><span>待办分层背景 · 示例</span></div>
            <TaskDetailLayout context-key="design-reference" :description="detailDemoDescription" :subtask-count="detailDemoSubtasks.length">
              <template #heading><h2 class="detail-demo-title">把一个想法拆成可执行的行动</h2></template>
              <template #tools>
                <TaskLabelChip v-for="tag in detailLabels" :key="tag" :tag="tag" removable @remove="toggleDemoTag(tag)" />
                <button ref="detailLabelAnchor" class="detail-demo-label-trigger" type="button" aria-haspopup="dialog" :aria-expanded="detailLabelsOpen" @click="detailLabelsOpen = !detailLabelsOpen"><i class="ri-add-line" />标签</button>
                <CellMenu v-if="detailLabelsOpen" :anchor="detailLabelAnchor" :min-width="300" custom-content @close="detailLabelsOpen = false" @ready="detailLabelInput?.focus({ preventScroll: true })">
                  <form class="detail-demo-labels" role="dialog" aria-label="标签演示" @submit.prevent="toggleDemoTag(demoTagQuery.trim())">
                    <input ref="detailLabelInput" v-model="demoTagQuery" aria-label="演示标签" placeholder="搜索或新建标签，回车添加" maxlength="40" />
                    <TaskLabelChoices :query="demoTagQuery" :catalog="demoTags" :selected="detailLabels" @choose="toggleDemoTag" />
                  </form>
                </CellMenu>
              </template>
              <template #summary="{ propertiesOpen }"><span v-if="!propertiesOpen">进行中 · P2 · 演示成员</span></template>
              <template #description="{ compact }"><MarkdownEditor v-model="detailDemoDescription" :min-height="compact ? 144 : 240" :hide-character-count="compact" placeholder="添加描述…支持 / 命令和粘贴图片" slash-commands /></template>
              <template #subtasks><h3>子任务</h3><label v-for="item in detailDemoSubtasks" :key="item.title" class="detail-demo-row"><input v-model="item.done" type="checkbox" />{{ item.title }}</label></template>
              <template #properties>
                <dl class="detail-demo-properties">
                  <dt>编号</dt><dd>#演示</dd>
                  <dt>状态</dt><dd><i aria-hidden="true" class="ri-circle-fill"></i><strong>进行中</strong></dd>
                  <dt>优先级</dt><dd><i aria-hidden="true" class="ri-flag-fill"></i><strong>P2</strong></dd>
                  <dt>负责人</dt><dd><i aria-hidden="true" class="ri-user-line"></i>演示成员</dd>
                </dl>
              </template>
              <template #comments><WaoField v-slot="{ id }" label="评论草稿（演示）"><textarea :id="id" v-model="detailDemoComment" rows="1" placeholder="写条评论，记录最新进展…" class="detail-demo-input"></textarea></WaoField></template>
            </TaskDetailLayout>
          </div>
        </template>

        <template v-else-if="active === 'states'">
          <div class="section-heading">
            <small>STATES</small>
            <h1>每一步，都有回应。</h1>
            <p>用文字、图标和操作共同表达状态，输入始终受到保护。</p>
          </div>
          <div class="state-selectors">
            <WaoButton
              v-for="item in states"
              :key="item.id"
              :variant="stateId === item.id ? 'primary' : 'secondary'"
              :aria-pressed="stateId === item.id"
              @click="setState(item.id)"
              >{{ item.label }}</WaoButton
            >
          </div>
          <WaoCard class="state-stage" padding="roomy"
            ><div
              role="status"
              aria-live="polite"
              :class="['state-copy', { danger: stateId === 'error', success: stateId === 'saved' }]"
            >
              <div v-if="stateId === 'loading'" class="wao-read-placeholder" aria-busy="true"></div>
              <template v-else>
                <i :class="state.icon" aria-hidden="true"></i>
                <h2>{{ state.title }}</h2>
                <p>{{ state.description }}</p>
              </template>
            </div>
            <div class="state-actions">
              <WaoButton v-if="stateId === 'error'" variant="primary" @click="retry"
                >重试演示</WaoButton
              ><WaoButton
                v-else-if="stateId === 'empty'"
                variant="primary"
                @click="setState('draft')"
                >开始演示</WaoButton
              ><WaoButton v-else-if="stateId === 'draft'" variant="primary" @click="retry"
                >演示保存</WaoButton
              ><template v-else-if="stateId === 'conflict'"
                ><WaoButton variant="primary" @click="setState('draft')">演示保留草稿</WaoButton
                ><WaoButton @click="setState('saved')">演示使用账号版本</WaoButton></template
              ><WaoButton v-else-if="stateId === 'saved'" @click="setState('draft')"
                >再编辑一次</WaoButton
              >
            </div></WaoCard
          >
          <p class="demonstration-note">
            冲突操作仅切换示例状态；真实功能需提供双方内容对比和版本检查。
          </p>
          <WaoCard class="feedback-examples" padding="roomy">
            <h2>公共反馈组件 · 合成演示</h2>
            <WaoButton @click="demoDomainStates.docs = demoDomainStates.docs === 'loading' ? 'loaded' : 'loading'">演示后台刷新</WaoButton>
            <SaveHint :saving="stateId === 'saving'" :draft="stateId === 'draft'" :failed="stateId === 'error'" :saved-at="stateId === 'saved' ? '2026-10-29T09:00:00+08:00' : null" />
            <DataLoadStatus :states="demoDomainStates" :recovering="demoRecoveringDomains" :active-domains="['docs']" @retry="demoDomainStates[$event] = 'loaded'" />
            <WaoEmptyState title="还没有项目" description="合成演示：空页面直接提供下一步。" icon="ri-stack-line"><template #actions><WaoButton variant="primary" @click="feedback = '演示创建入口，没有创建真实项目。'">创建第一个项目</WaoButton></template></WaoEmptyState>
            <WaoButton @click="showConfirmExample">演示删除确认与失败重试</WaoButton>
            <p>分页在窄屏显示当前页、上一页和下一页，保留页码跳转；触屏操作区至少 44px。</p>
            <WaoPagination v-model:page="examplePage" :page-count="24" :total="240" aria-label="示例分页" />
            <p>搜索“周一”或“提示词”，用上下键选择，按回车查看定位目标，按 Esc 清除。</p>
            <SettingsSearch current-tab="demo" @navigate="feedback = `演示找到设置入口：${$event}，没有离开本页。`" />
            <p role="status">{{ feedback }}</p>
          </WaoCard>
          <ConfirmActionDialog v-if="demoConfirmation" :action="demoConfirmation" :theme="theme" @close="demoConfirmation = null" />
        </template>

        <template v-else>
          <div class="section-heading">
            <small>ENGINEERING</small>
            <h1>同一份标准，一起维护。</h1>
            <p>已确认的风格沉淀在仓库，供不同开发者与 Agent 共同参考。</p>
          </div>
          <section class="reference-section">
            <h2>从这里开始</h2>
            <div class="reference-links">
              <a
                :href="`${repository}docs/design/wao-ui-system.md`"
                target="_blank"
                rel="noopener noreferrer"
                ><strong>界面设计系统</strong><span>通用规则、组件入口、验收与例外。</span
                ><i class="ri-external-link-line" aria-hidden="true"></i></a
              ><a href="/brand/guide.html" target="_blank" rel="noopener noreferrer"
                ><strong>品牌与素材</strong><span>标识、配色、伙伴和品牌表达。</span
                ><i class="ri-external-link-line" aria-hidden="true"></i></a
              ><a
                :href="`${repository}docs/design/settings-ui-pattern.md`"
                target="_blank"
                rel="noopener noreferrer"
                ><strong>设置规范</strong><span>分项布局、草稿保护与保存范围。</span
                ><i class="ri-external-link-line" aria-hidden="true"></i
              ></a>
            </div>
          </section>
          <section class="reference-section">
            <h2>开发顺序</h2>
            <ol class="engineering-list">
              <li>先读规范，定位已有组件和语义变量。</li>
              <li>复用卡片、按钮、字段及设置组件，保留业务保存与草稿规则。</li>
              <li>新增必要语义值时，同时维护主题、规范和这里的参考。</li>
              <li>执行增量样式检查，并验收明暗主题、窄屏、状态和键盘体验。</li>
            </ol>
            <code class="command">npm run ui:check -- --base origin/main</code>
            <p>
              检查新增的颜色字面值、圆角、阴影；不代替浏览器视觉验收。历史样式渐进迁移，必要例外逐声明记录理由。
            </p>
          </section>
          <WaoCard variant="soft"
            ><h3>参考与代码保持对应</h3>
            <p>
              颜色来自实际主题变量，卡片、按钮、字段、弹窗和设置区使用公共组件。组件变化，参考随同一版本更新。手机任务、日历、专注和项目工作区的页脚仅保留浏览器与备案入口，目标高度 44–60px，右侧为悬浮新建预留 56px；桌面保持完整品牌。
            </p></WaoCard
          >
        </template>
        <footer class="reference-footer">
          <span>WAO Design · 规范 1.2</span
          ><span>交互演示 · 本页输入不写入账号，离开页面即清除</span>
        </footer>
      </div>
    </div>

    <SettingsDialogShell v-if="longTitlePreview" :title="longPreviewTitle" :title-max-lines="2" :theme="theme" appearance="compact" width="760px" @close="longTitlePreview = false">
      <div class="dialog-demo-content">
        <details><summary tabindex="0">完整名称</summary><p>{{ longPreviewTitle }}</p></details>
        <p>标题保持紧凑，正文有足够阅读空间。这是合成演示，没有读取真实文件。</p>
      </div>
    </SettingsDialogShell>
    <SettingsDialogShell
      v-if="dialog"
      :theme="theme"
      :title="
        dialog === 'settings'
          ? '表达设置示例'
          : dialog === 'form'
            ? '记录表单示例'
            : '关闭前的选择示例'
      "
      description="仅用于设计参考，不修改任何真实设置。"
      :width="dialog === 'settings' ? '1000px' : dialog === 'form' ? '760px' : '460px'"
      :height="dialog === 'settings' ? undefined : 'auto'"
      @close="dialog = null"
    >
      <AiSettingsLayout
        v-if="dialog === 'settings'"
        v-model:active="settingSection"
        :items="settingItems"
        :scope-note="'交互演示，不连接模型目录\n不写入账号设置'"
      >
        <div class="dialog-demo-content">
          <template v-if="settingSection === 'expression'"
            ><h3>表达偏好</h3>
            <p>下面是演示内容，修改后切换项目或关闭重开，仍保留在本页。</p>
            <p>模型与思考深度按能力独立设置；正文润色默认低思考，其他能力保留各自选择。字段与保存栏沿用同一组件。</p>
            <AiPromptEditor
              v-model="prompt"
              :default-value="defaultPrompt"
              label="演示提示词"
              editor-id="design-prompt" /></template
          ><template v-else-if="settingSection === 'thinking' || settingSection === 'thinking-style'">
            <h3>{{ settingSection === 'thinking' ? '思考洞察' : '思考图样式' }}</h3>
            <p>演示：洞察决定发现什么，绘图决定怎样表达。保存后可重做第二张图，第一张总览图保留。本页不写入账号或调用模型。</p>
            <AiPromptEditor
              v-model="thinkingDemo[settingSection === 'thinking' ? 'thinking' : 'style']"
              :default-value="settingSection === 'thinking' ? '演示：发现可继续推演的关系和具体问题，区分观察与推测。' : '演示：用关系图表达关键发现，减少空白，中文清晰。'"
              :label="settingSection === 'thinking' ? '演示洞察提示词' : '演示思考图绘图提示词'"
              :editor-id="`design-${settingSection}`" empty-uses-default />
          </template><AiSettingsToggleRow
            v-else
            v-model="automatic"
            title="自动处理示例"
            description="展示现有开关组件的尺寸与层级，不执行自动处理。"
            icon="ri-magic-line"
            control-label="自动处理示例"
          />
        </div>
        <template #footer
          ><div class="demo-save-footer">
            <AiSettingsSaveStatus
              :text="saveText"
              :dirty="dirty"
              :loading="false"
              :saving="saving"
              :error="false"
              hint="演示输入仅存在本页，刷新后清除"
            />
            <div class="button-examples">
              <WaoButton @click="dialog = null">关闭</WaoButton
              ><WaoButton variant="primary" :loading="saving" :disabled="!dirty" @click="saveDemo"
                >演示保存</WaoButton
              >
            </div>
          </div></template
        >
      </AiSettingsLayout>
      <div v-else class="dialog-demo-content">
        <template v-if="dialog === 'form'"
          ><WaoField label="标题示例" hint="仅用于观察表单与草稿状态。"
            ><template #default="field"
              ><input
                :id="field.id"
                v-model="formTitle"
                :aria-describedby="field.describedBy" /></template></WaoField></template
        ><template v-else
          ><h3>还没写完，也没关系。</h3>
          <p>演示关闭后输入仍留在本页。业务弹窗应根据保存规则，清楚说明保留或放弃。</p></template
        >
      </div>
      <template v-if="dialog !== 'settings'" #footer
        ><div class="demo-save-footer">
          <AiSettingsSaveStatus
            :text="saveText"
            :dirty="dirty"
            :loading="false"
            :saving="saving"
            :error="false"
            hint="交互演示，不写入账号"
          />
          <div class="button-examples">
            <WaoButton @click="dialog = null">继续查看</WaoButton
            ><WaoButton
              v-if="dialog === 'form'"
              variant="primary"
              :loading="saving"
              :disabled="!dirty"
              @click="saveDemo"
              >演示保存</WaoButton
            ><WaoButton v-else variant="primary" @click="dialog = null">关闭示例</WaoButton>
          </div>
        </div></template
      >
    </SettingsDialogShell>
  </main>
</template>

<style scoped>
.demo-project-settings { display: flex; flex: 1; min-height: 0; }
.demo-project-fields { display: grid; gap: var(--wao-space-2); }
.recap-example { width:100%; height:640px; border:1px solid var(--wao-line); border-radius:var(--wao-radius-card); }
.detail-demo-row input[type=checkbox] { appearance:none; width:14px; height:14px; border:1px solid var(--wao-primary); border-radius:var(--wao-radius-checkbox); background:var(--wao-bg-card); display:inline-grid; place-content:center; }
.detail-demo-row input[type=checkbox]:checked { background:var(--wao-primary); }
.detail-demo-row input[type=checkbox]:checked::after { content:"✓"; color:var(--wao-on-primary); font-size:var(--wao-font-caption); }
.resize-example { position: relative; max-width: 100%; padding: var(--wao-space-2); border: 1px solid var(--wao-line); background: var(--wao-bg-sub); }
.detail-demo-title { margin: 0; font-size: var(--wao-font-title); line-height: 1.4; font-weight: 600; }
.task-detail-demo { height: 620px; display: flex; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-modal); overflow: hidden; background: var(--wao-bg-card); }
.detail-demo-input { box-sizing: border-box; width: 100%; min-height: 42px; padding: var(--wao-space-1); resize: vertical; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); font: inherit; }
.detail-demo-input:focus, .detail-demo-input:not(:placeholder-shown) { min-height: 88px; }
.detail-demo-properties { display: grid; grid-template-columns: 60px 1fr; align-items: center; gap: var(--wao-space-1); }
.detail-demo-properties dt { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.detail-demo-properties dd { display: flex; gap: var(--wao-space-1); align-items: center; margin: 0; padding: var(--wao-space-1); font-size: var(--wao-font-body); }
.detail-demo-properties i { color: var(--wao-primary); text-align: center; width: 20px; }
.detail-demo-row { display: flex; align-items: center; gap: var(--wao-space-1); padding: var(--wao-space-1) 0; min-height: 44px; border-bottom: 1px solid var(--wao-line); }
.density-examples { display: flex; flex-wrap: wrap; gap: var(--wao-space-1); margin-bottom: var(--wao-space-1); }
.detail-demo-label-trigger { border: 0; background: transparent; color: var(--wao-text-3); min-height: 44px; font: inherit; cursor: pointer; }
.detail-demo-labels { box-sizing: border-box; width: 288px; max-width: calc(100vw - 26px); display: grid; gap: var(--wao-space-1); padding: var(--wao-space-1); color: var(--wao-text); font: 400 var(--wao-font-body)/1.5 var(--wao-font); }
.detail-demo-labels input { min-width: 0; width: 100%; padding: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); font: inherit; }
.detail-demo-row input { accent-color: var(--wao-primary); }
.design-reference {
  min-height: 100dvh;
  background: var(--wao-bg-page);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  line-height: 1.6;
}
.reference-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--wao-space-2);
  padding: 20px var(--wao-space-4);
  border-bottom: 1px solid var(--wao-line);
}
.reference-signature {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  color: var(--wao-primary-text);
}
.reference-title {
  padding-left: var(--wao-space-2);
  border-left: 1px solid var(--wao-line);
  color: var(--wao-text);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-3);
  font-size: var(--wao-font-caption);
}
.theme-picker {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-text-3);
}
select {
  min-height: var(--wao-control-height);
  padding: 6px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
}
.reference-layout {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  min-height: calc(100dvh - 81px);
}
.reference-sidebar {
  padding: var(--wao-space-3) 12px;
  background: var(--wao-bg-sub);
  border-right: 1px solid var(--wao-line);
  display: flex;
  flex-direction: column;
}
.reference-sidebar > p {
  padding: 0 12px;
  font-size: var(--wao-font-caption);
}
nav {
  display: grid;
  gap: var(--wao-space-1);
}
nav button {
  display: flex;
  gap: var(--wao-space-1);
  align-items: center;
  min-height: 44px;
  padding: 10px 12px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  text-align: left;
}
nav button[aria-pressed='true'] {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
nav button i {
  font-size: 16px;
}
.sidebar-note {
  display: grid;
  gap: 4px;
  margin: var(--wao-space-4) 12px 0;
  padding-top: var(--wao-space-3);
  border-top: 1px solid var(--wao-line);
  font-size: var(--wao-font-caption);
}
.sidebar-note span {
  color: var(--wao-text-3);
}
.reference-content {
  min-width: 0;
  width: 100%;
  max-width: 1200px;
  padding: var(--wao-space-4);
}
.section-heading {
  padding-bottom: var(--wao-space-3);
  border-bottom: 1px solid var(--wao-line);
}
.section-heading > small {
  color: var(--wao-primary-text);
  letter-spacing: 0.12em;
  font-size: 11px;
}
h1 {
  font-size: var(--wao-font-title);
  margin: 10px 0;
  font-weight: 600;
  line-height: 1.4;
}
h2 {
  font-size: 16px;
  font-weight: 600;
  margin: 0 0 var(--wao-space-2);
}
h3 {
  font-size: 16px;
  font-weight: 500;
  margin: 12px 0 10px;
  line-height: 1.5;
}
p {
  color: var(--wao-text-3);
  font-size: 13px;
  line-height: 1.8;
  margin: 0;
}
.reference-section {
  margin-top: var(--wao-space-3);
}
.section-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-2);
}
.section-title > span,
small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.color-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--wao-space-2);
}
.color-swatch {
  height: 64px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  margin-bottom: 8px;
}
.color-item strong {
  font-size: 13px;
  font-weight: 500;
  display: block;
}
.color-item code {
  display: block;
  font: 11px/1.7 var(--wao-font-mono);
  color: var(--wao-text-3);
  overflow-wrap: anywhere;
}
.color-item p {
  font-size: var(--wao-font-caption);
}
.semantic-colors {
  display: flex;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
  margin-top: var(--wao-space-2);
}
.semantic-colors span,
.example-tag {
  font-size: var(--wao-font-caption);
  border-radius: var(--wao-radius-control);
  padding: 4px 10px;
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}
.success {
  color: var(--wao-success-strong) !important;
}
.semantic-colors .success,
.example-tag.success {
  background: var(--wao-success-bg);
}
.warning {
  color: var(--wao-warning-strong) !important;
}
.semantic-colors .warning {
  background: var(--wao-warning-bg);
}
.danger {
  color: var(--wao-danger-strong) !important;
}
.semantic-colors .danger {
  background: var(--wao-danger-bg);
}
.two-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-3);
}
.two-columns > .reference-section {
  padding-top: var(--wao-space-3);
  border-top: 1px solid var(--wao-line);
}
.eyebrow {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.type-example {
  font-size: var(--wao-font-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  margin-top: var(--wao-space-2);
}
.section-type-example { font-size: var(--wao-font-section); font-weight: var(--wao-weight-heading); }
.card-type-example { font-size: var(--wao-font-card-title); font-weight: var(--wao-weight-heading); }
.help-type-example { font-size: var(--wao-font-help); color: var(--wao-text-3); }
.reading-type-example { margin-top: var(--wao-space-3); }
.reading-type-example :deep(.md-body .tiptap) { font-size: var(--wao-font-reading); }
.body-example {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.measurements {
  margin-top: var(--wao-space-3);
  font-size: var(--wao-font-caption);
}
.spacing-examples {
  display: flex;
  gap: var(--wao-space-3);
  margin: var(--wao-space-2) 0;
}
.spacing-examples div {
  display: grid;
  gap: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.spacing-examples i {
  display: block;
  height: 8px;
  background: var(--wao-primary-soft);
}
.outline-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: var(--wao-space-2) 0;
  gap: 8px;
}
.outline-row > span {
  display: flex;
  gap: var(--wao-space-2);
  color: var(--wao-primary-text);
  font-size: 20px;
}
.two-columns .wao-card {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: var(--wao-space-2);
}
.two-columns .wao-field {
  margin-bottom: var(--wao-space-2);
}
.message-card-examples {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(20rem, 100%), 1fr));
  align-items: start;
  gap: var(--wao-space-2);
}
.card-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wao-space-2);
}
.card-grid .wao-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.card-grid .wao-card p {
  margin-bottom: var(--wao-space-2);
}
.card-grid .wao-card .wao-button,
.card-grid .example-tag {
  margin-top: auto;
}
.button-examples {
  display: flex;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.demo-feedback {
  margin-top: var(--wao-space-2);
}
.popover-sample {
  display: grid;
  justify-items: start;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
}
.popover-sample span {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.state-selectors {
  display: flex;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
  margin: var(--wao-space-3) 0;
}
.state-stage {
  min-height: 280px;
  display: grid;
  align-content: center;
  justify-items: center;
  text-align: center;
  gap: var(--wao-space-2);
}
.state-copy {
  color: var(--wao-text-3);
}
.state-copy > i {
  font-size: 30px;
}
.state-copy h2 {
  margin: 12px 0 8px;
  color: var(--wao-text);
  font-size: 20px;
}
.state-copy p {
  max-width: 560px;
}
.state-actions {
  display: flex;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
  justify-content: center;
}
.demonstration-note {
  margin-top: var(--wao-space-2);
}
.reference-links {
  display: grid;
  gap: var(--wao-space-2);
}
.reference-links a {
  display: grid;
  grid-template-columns: 140px minmax(0, 1fr) 18px;
  gap: var(--wao-space-2);
  padding: 16px 0;
  border-bottom: 1px solid var(--wao-line);
  color: var(--wao-text);
  text-decoration: none;
}
.reference-links a:hover strong {
  color: var(--wao-primary-text);
}
.reference-links span {
  color: var(--wao-text-3);
  font-size: 13px;
}
.engineering-list {
  padding-left: 20px;
  color: var(--wao-text-3);
  line-height: 2;
}
.command {
  display: block;
  padding: var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  font: 12px/1.8 var(--wao-font-mono);
  overflow-wrap: anywhere;
  margin-bottom: var(--wao-space-2);
}
.reference-section + .wao-card {
  margin-top: var(--wao-space-3);
}
.reference-footer {
  display: flex;
  gap: var(--wao-space-2);
  justify-content: space-between;
  flex-wrap: wrap;
  border-top: 1px solid var(--wao-line);
  padding-top: var(--wao-space-2);
  margin-top: var(--wao-space-4);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.dialog-demo-content {
  padding: var(--wao-space-3);
}
.dialog-demo-content h3 {
  margin-top: 0;
}
.dialog-demo-content p {
  margin-bottom: var(--wao-space-2);
}
.demo-save-footer {
  display: flex;
  gap: var(--wao-space-2);
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
}
@media (max-width: 1000px) {
  .card-grid {
    grid-template-columns: 1fr;
  }
  .color-grid {
    gap: var(--wao-space-1);
  }
}
@media (max-width: 650px) {
  .reference-header {
    padding: var(--wao-space-2);
    flex-wrap: wrap;
  }
  .header-actions {
    width: 100%;
    justify-content: space-between;
  }
  .reference-layout {
    display: block;
  }
  .reference-sidebar {
    padding: 12px var(--wao-space-2);
    border-right: 0;
    border-bottom: 1px solid var(--wao-line);
  }
  .reference-sidebar > p,
  .sidebar-note {
    display: none;
  }
  nav {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
  }
  nav button {
    padding: 8px;
    font-size: 13px;
  }
  .reference-content {
    padding: var(--wao-space-3) var(--wao-space-2);
  }
  .two-columns {
    grid-template-columns: 1fr;
    gap: var(--wao-space-2);
  }
  .color-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--wao-space-2);
  }
  .section-title {
    display: block;
    margin-bottom: var(--wao-space-2);
  }
  .reference-links a {
    grid-template-columns: minmax(0, 1fr) 18px;
    gap: 4px;
  }
  .reference-links a span {
    grid-column: 1;
  }
  .reference-links a i {
    grid-column: 2;
    grid-row: 1;
  }
  .theme-picker select {
    font-size: 16px;
  }
  .demo-save-footer > .button-examples {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
