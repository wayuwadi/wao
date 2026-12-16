import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TodoListHeader from '@/components/todo/TodoListHeader.vue'
import TodoView from '@/views/TodoView.vue'
import { defaultTodoView, decodeTodoDisplay } from '@/utils/todoViewSettings'
import { useSessionStore } from '@/stores/session'
import { seedDataStore } from './helpers/seedDataStore'
vi.mock('vue-router',()=>({useRoute:()=>({query:{}}),useRouter:()=>({push:vi.fn(),replace:vi.fn()})}))
vi.mock('@/api/taskLabels',()=>({fetchTaskLabels:vi.fn(async()=>[]),saveTaskLabels:vi.fn()}))
vi.mock('@/api/favorites',async original=>({...await original<object>(),fetchPreference:vi.fn(async()=>''),savePreference:vi.fn()}))
vi.mock('@/api/smartListVisibility',()=>({fetchSmartListVisibility:vi.fn(async()=>({})),saveSmartListVisibility:vi.fn()}))
enableAutoUnmount(afterEach)
const originalWidth=window.innerWidth
afterEach(()=>{Object.defineProperty(window,'innerWidth',{value:originalWidth,configurable:true})})
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();setActivePinia(createPinia())
  useSessionStore().accept({accountId:'header-account',member:{id:'me',name:'成员',initial:'测',role:'',color:''},identities:[],createdAt:''})
  const data=seedDataStore();data.tasks=[];data.taskLoadState='loaded';data.apiLive=false
})
const viewOptions={global:{stubs:{ProjectChecklistView:{template:'<div><slot name="list-header" /></div>'},TodoOrganization:{template:'<button aria-label="筛选入口">筛选</button>'},TodoFolderNavigation:true,TaskQuadrantView:true,TaskTimeSettings:true,MarkdownEditor:true,TaskDocuments:true}}}

it('搜索框常驻在显示已完成、排序和放大镜之前，可直接输入',async()=>{
  const wrapper=mount(TodoListHeader,{props:{heading:'所有',count:3,selection:'all',navigationCollapsed:false,creating:false,error:'',view:defaultTodoView(),display:decodeTodoDisplay(null),syncError:'',destination:'收集箱',quick:''},slots:{appearance:'<button aria-label="待办背景颜色">外观</button>',filters:'<button aria-label="示例筛选">筛选</button>'}})
  expect(wrapper.find('[aria-label="示例筛选"]').exists()).toBe(false)
  expect(wrapper.findAll('header input,header button').map(b=>b.attributes('aria-label'))).toEqual(['搜索任务','显示已完成','分组与排序','聚焦搜索框'])
  expect(wrapper.find('.capture-fields').exists()).toBe(false)
  await wrapper.get('.completed-toggle').trigger('click')
  expect(wrapper.emitted('view')).toEqual([[{showDone:true}]])
  await wrapper.get('[aria-label="搜索任务"]').setValue('名称')
  expect(wrapper.emitted('update:query')?.[0]).toEqual(['名称'])
})

it('任务搜索在中文组字结束后才响应 Escape，清空时保留焦点',async()=>{
  const wrapper=mount(TodoListHeader,{attachTo:document.body,props:{heading:'所有',count:3,selection:'all',navigationCollapsed:false,creating:false,error:'',view:defaultTodoView(),display:decodeTodoDisplay(null),syncError:'',destination:'收集箱',quick:'',query:'名称'}})
  const input=wrapper.get('input[type="search"]')
  await input.trigger('compositionstart')
  await input.trigger('keydown',{key:'Escape'})
  expect(wrapper.emitted('update:query')).toBeUndefined()
  await input.trigger('compositionend')
  await input.trigger('keydown',{key:'Escape'})
  expect(wrapper.emitted('update:query')).toEqual([['']])
  expect(document.activeElement).toBe(input.element)
})

it('手机首次打开收起导航，明确展开后重新打开保留选择',async()=>{
  Object.defineProperty(window,'innerWidth',{value:390,configurable:true})
  let wrapper=mount(TodoView,viewOptions);await flushPromises()
  expect(wrapper.get('[aria-label="展开待办导航"]').attributes('aria-expanded')).toBe('false')
  expect(wrapper.findAll('[aria-label="筛选入口"]')).toHaveLength(0)
  await wrapper.get('[aria-label="展开待办导航"]').trigger('click')
  expect(wrapper.get('[aria-label="收起待办导航"]').attributes('aria-expanded')).toBe('true')
  wrapper.unmount();wrapper=mount(TodoView,viewOptions);await flushPromises()
  expect(wrapper.get('[aria-label="收起待办导航"]').attributes('aria-expanded')).toBe('true')
})

it('桌面首次保留导航，已有明确收起设置不受默认值影响',async()=>{
  Object.defineProperty(window,'innerWidth',{value:1280,configurable:true})
  let wrapper=mount(TodoView,viewOptions);await flushPromises()
  expect(wrapper.find('[aria-label="收起待办导航"]').exists()).toBe(true)
  wrapper.unmount()
  sessionStorage.setItem('wao-task-view-v1:header-account:me:todo',JSON.stringify({navigationCollapsed:true,selection:'all'}))
  wrapper=mount(TodoView,viewOptions);await flushPromises()
  expect(wrapper.find('[aria-label="展开待办导航"]').exists()).toBe(true)
})

it('目录分隔线支持方向键、记忆宽度、双击复位和成员隔离',async()=>{
  const selector='[role="separator"][aria-label="调整待办目录宽度"]'
  let w=mount(TodoView,viewOptions)
  await flushPromises()
  await w.get(selector).trigger('keydown',{key:'ArrowRight'})
  expect(w.get('.task-workspace').attributes('style')).toContain('226px')
  w.unmount()
  w=mount(TodoView,viewOptions)
  await flushPromises()
  expect(w.get(selector).attributes('aria-valuenow')).toBe('226')
  await w.get(selector).trigger('dblclick')
  expect(w.get(selector).attributes('aria-valuenow')).toBe('210')
  await w.get(selector).trigger('keydown',{key:'ArrowLeft'})
  useSessionStore().accept({accountId:'other',member:{id:'other',name:'其他成员',initial:'乙',role:'',color:''},identities:[],createdAt:''})
  await flushPromises()
  expect(w.get(selector).attributes('aria-valuenow')).toBe('210')
})
