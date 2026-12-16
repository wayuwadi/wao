import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { seedDataStore } from './helpers/seedDataStore'
import { projectWorkItems } from '@/utils/projectWorkItems'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import TaskContextMenu from '@/components/task/TaskContextMenu.vue'
import { todayIso } from '@/utils/time'
vi.mock('vue-router',()=>({useRouter:()=>({push:vi.fn()})}))
enableAutoUnmount(afterEach)
beforeEach(()=>{localStorage.clear();sessionStorage.clear();setActivePinia(createPinia());seedDataStore()})
async function setup(){
 const data=useDataStore(),base=data.tasks[0]!
 data.tasks=[{...base,id:'parent',due:'2000-01-01',subs:[{id:'child',text:'测试子项',due:'2001-01-01',done:false}]}]
 const p=projectWorkItems(data.tasks), child=p.items.find(t=>t.id!== 'parent')!
 const patch=vi.spyOn(data,'patchTask').mockImplementation(()=>{})
 const update=vi.spyOn(data,'updateSub').mockImplementation(()=>{})
 vi.spyOn(data,'flushTask').mockResolvedValue();vi.spyOn(data,'taskSaveState').mockReturnValue('saved')
 const wrapper=mount(TaskContextMenu,{props:{itemRefs:p.refs},global:{stubs:{Teleport:true,ChatShareDialog:true}}})
 await wrapper.vm.openAt(new MouseEvent('contextmenu'),child)
 return {data,child,patch,update,wrapper}
}
describe('统一任务菜单',()=>{
 it('聊天快捷入口保留子项对应的主任务和真实子项编号',async()=>{
  const {wrapper,patch,update}=await setup()
  await wrapper.get('[aria-label="分享到聊天"]').trigger('click')
  expect(wrapper.getComponent(ChatShareDialog).props('source')).toEqual({kind:'task',id:'parent',subId:'child'})
  expect(patch).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
 })
 it('日期图标有可访问名称，清除日期只定位右键命中的子项',async()=>{
  const {wrapper,patch,update}=await setup()
  expect(wrapper.findAll('.quick-actions')[0]!.findAll('button').map(b=>b.attributes('aria-label'))).toEqual(['今天','明天','一周后','选择日期','清除日期'])
  await wrapper.get('[aria-label="清除日期"]').trigger('click');await flushPromises()
  expect(update).toHaveBeenCalledExactlyOnceWith('parent','child',{due:''});expect(patch).not.toHaveBeenCalled()
  expect(wrapper.emitted('dateChanging')).toEqual([['sub:parent:child']])
 })
 it('日期快捷键取今天，优先级旗标保存子项独立优先级',async()=>{
  const {wrapper,update,child}=await setup()
  await wrapper.get('[aria-label="今天"]').trigger('click');await flushPromises()
  expect(update).toHaveBeenCalledWith('parent','child',{due:todayIso()})
  await wrapper.vm.openAt(new MouseEvent('contextmenu'),child)
  await wrapper.get('[aria-label="P1 · 高优先级"]').trigger('click');await flushPromises()
  expect(update).toHaveBeenCalledWith('parent','child',{pr:'P1'})
 })
 it('已有冲突不覆盖，失败后提供真实的保存问题入口',async()=>{
  const {data,wrapper,update}=await setup()
  vi.mocked(data.taskSaveState).mockReturnValue('error')
  await wrapper.get('[aria-label="今天"]').trigger('click');await flushPromises()
  expect(update).not.toHaveBeenCalled();expect(wrapper.text()).toContain('已有的保存问题')
  expect(wrapper.findAll('button').some(b=>b.text()==='查看保存问题')).toBe(true)
 })
 it('内嵌子项删除失败后保留真实源 ID，投影移除后仍能重试',async()=>{
  const {data,wrapper}=await setup()
  const remove=vi.spyOn(data,'removeSub')
  vi.mocked(data.flushTask).mockImplementationOnce(async()=>{vi.mocked(data.taskSaveState).mockReturnValue('error')})
  await wrapper.get('[aria-label="删除子任务"]').trigger('click')
  expect(remove).not.toHaveBeenCalled()
  await wrapper.get('form').trigger('submit');await flushPromises()
  expect(remove).toHaveBeenCalledWith('parent','child')
  const p=projectWorkItems(data.tasks);await wrapper.setProps({itemRefs:p.refs})
  vi.mocked(data.flushTask).mockImplementationOnce(async()=>{vi.mocked(data.taskSaveState).mockReturnValue('saved')})
  await wrapper.get('form').trigger('submit');await flushPromises()
  expect(remove).toHaveBeenCalledTimes(1)
  expect(vi.mocked(data.flushTask).mock.calls.map(call=>call[0])).toEqual(['parent','parent'])
  expect(wrapper.find('form').exists()).toBe(false)
 })
 it('状态图标紧跟优先级，默认未开始，切换进行中只保存一次',async()=>{
  const {data,wrapper,patch}=await setup()
  const task=data.tasks[0]!
  task.status='待办'
  await wrapper.vm.openAt(new MouseEvent('contextmenu'),task)
  expect(wrapper.findAll('.quick-section .wao-context-label').map(el=>el.text())).toEqual(['日期','优先级','状态'])
  const buttons=wrapper.findAll('.quick-actions')[2]!.findAll('[role=menuitemradio]')
  expect(buttons.map(b=>b.attributes('aria-label'))).toEqual(['未开始','进行中','待验证'])
  expect(buttons.map(b=>b.attributes('aria-checked'))).toEqual(['true','false','false'])
  expect(buttons.map(b=>b.get('i').attributes('class'))).toEqual(['ri-checkbox-blank-circle-line','ri-progress-4-line','ri-progress-6-line'])
  for(const b of buttons){
   expect(b.get('i').attributes('style')).toBeUndefined()
   expect(b.text()).toBe('')
   expect(b.get('i').attributes('class')).toMatch(/^ri-/)
   expect(b.attributes('title')).toBe(b.attributes('aria-label'))
  }
  await buttons[1]!.trigger('click');await flushPromises()
  expect(patch).toHaveBeenCalledExactlyOnceWith('parent',{status:'进行中'})
  expect(data.flushTask).toHaveBeenCalledExactlyOnceWith('parent')
  await wrapper.vm.openAt(new MouseEvent('contextmenu'),{...task,status:'收集中'})
  expect(wrapper.find('[aria-label="收集"]').exists()).toBe(false)
  expect(wrapper.get('[aria-label="未开始"]').attributes('aria-checked')).toBe('true')
  await wrapper.get('[aria-label="未开始"]').trigger('click');await flushPromises()
  expect(patch).toHaveBeenCalledTimes(1)
 })
 it('主任务和内嵌子项都不再提供已移除的操作',async()=>{
  const {data,child,wrapper}=await setup()
  for(const task of [child,data.tasks[0]!]){
   await wrapper.vm.openAt(new MouseEvent('contextmenu'),task)
   const labels=wrapper.findAll('[role=menu] button').map(b=>b.attributes('aria-label'))
   for(const removed of ['已完成','置顶','取消置顶','重试同步置顶','关联主任务','调整主任务','移动到','标签','上传附件','任务动态','保存为模板','创建副本','导出 Markdown','打印','复制任务编号','打开任务详情']){
    expect(labels).not.toContain(removed)
   }
   expect(labels).toEqual(expect.arrayContaining(['添加子任务','复制链接','放弃','转换为笔记']))
  }
 })
 it('子项只显示支持的状态，保存失败可查看原任务的保存问题',async()=>{
  const {data,wrapper,patch}=await setup()
  const set=vi.spyOn(data,'setSubState')
  expect(wrapper.findAll('.quick-actions')[1]!.find('[aria-checked=true]').exists()).toBe(false)
  expect(wrapper.findAll('.quick-actions')[2]!.findAll('button').map(b=>b.attributes('title'))).toEqual(['未开始','进行中','待验证'])
  vi.mocked(data.flushTask).mockImplementationOnce(async()=>{vi.mocked(data.taskSaveState).mockReturnValue('error')})
  await wrapper.get('[aria-label="待验证"]').trigger('click');await flushPromises()
  expect(set).toHaveBeenCalledExactlyOnceWith('parent','child','待验证')
  expect(patch).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('查看保存问题')
 })
 it('已完成任务不勾选未完成状态，笔记和已放弃任务不展示状态行',async()=>{
  const {data,wrapper}=await setup()
  const task=data.tasks[0]!
  await wrapper.vm.openAt(new MouseEvent('contextmenu'),{...task,status:'已完成'})
  expect(wrapper.findAll('.quick-actions')[2]!.find('[aria-checked=true]').exists()).toBe(false)
  for(const item of [{status:'已放弃'},{workItemType:'note'}] as const){
   await wrapper.vm.openAt(new MouseEvent('contextmenu'),{...task,...item})
   expect(wrapper.findAll('.quick-actions')).toHaveLength(2)
  }
 })
})

it('放弃先确认再保存命中的子项，转换沿用统一事务',async()=>{
 const {wrapper,data,child}=await setup()
 const operation=vi.spyOn(data,'taskMenuOperation').mockResolvedValue('parent')
 await wrapper.get('[aria-label="放弃"]').trigger('click');expect(operation).not.toHaveBeenCalled()
 await wrapper.get('form').trigger('submit');await flushPromises()
 expect(operation).toHaveBeenCalledWith('parent','child','abandon')
 await wrapper.vm.openAt(new MouseEvent('contextmenu'),child)
 await wrapper.get('[aria-label="转换为笔记"]').trigger('click');await wrapper.get('form').trigger('submit');await flushPromises()
 expect(operation).toHaveBeenCalledWith('parent','child','note')
})
it('父任务阻止有损笔记转换；已放弃任务提供恢复，笔记提供反向转换',async()=>{
 const {wrapper,data,child}=await setup()
 await wrapper.vm.openAt(new MouseEvent('contextmenu'),data.tasks[0]!)
 expect(wrapper.get('[aria-label="转换为笔记"]').attributes('disabled')).toBeDefined()
 await wrapper.vm.openAt(new MouseEvent('contextmenu'),{...child,status:'已放弃'})
 expect(wrapper.find('[aria-label="重新开始"]').exists()).toBe(true)
 await wrapper.vm.openAt(new MouseEvent('contextmenu'),{...child,workItemType:'note'})
 expect(wrapper.find('[aria-label="转换为任务"]').exists()).toBe(true)
 expect(wrapper.get('[aria-label="添加子任务"]').attributes('disabled')).toBeDefined()
})
