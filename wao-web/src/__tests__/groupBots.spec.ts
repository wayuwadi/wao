import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import GroupBots from '@/components/chat/GroupBots.vue'
import * as api from '@/api/conversations'

const bot: api.GroupBot = {
  id: 'test-bot',
  name: '构建通知',
  description: '',
  avatarColor: '#7957ed',
  avatarVersion: 0,
}

let wrapper: VueWrapper
const dialog = () => wrapper.get('[role="dialog"]')
const saveButton = () => dialog().findAll('button').find((button) => button.text() === '保存')!

function start() {
  wrapper = mount(GroupBots, {
    props: { roomId: 'demo', canManage: true },
    global: { stubs: { Teleport: true } },
  })
  return flushPromises()
}

describe('群机器人保存', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  it('直接使用创建回执显示机器人和 Webhook 地址', async () => {
    const list = vi.spyOn(api, 'groupBots').mockResolvedValue([])
    const detail = vi.spyOn(api, 'botDetail')
    const create = vi.spyOn(api, 'addGroupBot').mockResolvedValue({
      id: bot.id, token: 'local-test-token', profile: bot,
    })
    await start()
    await wrapper.get('[aria-label="添加机器人"]').trigger('click')
    await dialog().get<HTMLInputElement>('input[maxlength="60"]').setValue(bot.name)
    await saveButton().trigger('click')
    await flushPromises()

    expect(create).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
    expect(detail).not.toHaveBeenCalled()
    expect(wrapper.get('.im-bot-row').text()).toContain(bot.name)
    expect(dialog().get<HTMLInputElement>('[aria-label="Webhook 地址"]').element.value)
      .toContain('/api/public/group-hook/local-test-token')
    expect(saveButton().attributes('disabled')).toBeUndefined()
  })

  it('旧服务端的编辑回执也能立即关闭弹窗，列表在后台刷新', async () => {
    const list = vi.spyOn(api, 'groupBots').mockResolvedValueOnce([bot])
      .mockImplementationOnce(() => new Promise(() => {}))
    vi.spyOn(api, 'botDetail').mockResolvedValue({ token: null })
    vi.spyOn(api, 'saveGroupBot')
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce(null)
    await start()
    await wrapper.get('.im-bot-row').trigger('click')
    await dialog().get<HTMLInputElement>('input[maxlength="60"]').setValue('部署通知')

    await saveButton().trigger('click')
    await flushPromises()
    expect(dialog().get('[role="alert"]').text()).toContain('网络中断')
    expect(dialog().get<HTMLInputElement>('input[maxlength="60"]').element.value).toBe('部署通知')

    await saveButton().trigger('click')
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.get('.im-bot-row').text()).toContain('部署通知')
  })

  it('机器人色板大小写归一化选中并渲染居中勾选图标', async () => {
    vi.spyOn(api, 'groupBots').mockResolvedValue([{ ...bot, avatarColor: '#7957ED' }])
    vi.spyOn(api, 'botDetail').mockResolvedValue({ token: 'tok-upper' })
    await start()
    await wrapper.get('.im-bot-row').trigger('click')
    await flushPromises()

    const activeDot = dialog().get('.group-bot-color-dot[aria-pressed="true"]')
    expect(activeDot.attributes('aria-label')).toBe('机器人颜色 #7957ed')
    expect(activeDot.find('.group-bot-color-check.ri-check-line').exists()).toBe(true)
  })

  it('群机器人抽屉双入口按钮统一应用全宽等宽样式类', async () => {
    vi.spyOn(api, 'groupBots').mockResolvedValue([])
    await start()

    const twinBtn = wrapper.get('[aria-label="添加我的 Orca 数字分身"]')
    const webhookBtn = wrapper.get('[aria-label="添加机器人"]')
    expect(twinBtn.classes()).toContain('group-bots-entry-btn')
    expect(webhookBtn.classes()).toContain('group-bots-entry-btn')
  })
})
