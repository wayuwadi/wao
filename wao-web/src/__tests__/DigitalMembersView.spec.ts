import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import DigitalMembersView from '@/views/DigitalMembersView.vue'
import type { DigitalLibrary, DigitalSubject } from '@/api/digitalMembers'
import { rememberDigitalDraft, readDigitalDraft } from '@/utils/digitalMemberDraft'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  look: vi.fn(),
  version: vi.fn(),
  confirm: vi.fn(),
  deleteVersion: vi.fn(),
  restoreVersion: vi.fn(),
  bind: vi.fn(),
  generate: vi.fn(),
  poll: vi.fn(),
}))
let session: { userId: string }
vi.mock('@/stores/session', () => ({ useSessionStore: () => session }))
vi.mock('@/api/digitalMembers', () => ({
  fetchDigitalLibrary: api.list,
  createDigitalSubject: api.create,
  updateDigitalSubject: api.patch,
  uploadDigitalAsset: api.upload,
  deleteDigitalAsset: api.remove,
  createDigitalLook: api.look,
  createDigitalVersion: api.version,
  confirmDigitalVersion: api.confirm,
  deleteDigitalVersion: api.deleteVersion,
  restoreDigitalVersion: api.restoreVersion,
  saveDigitalBinding: api.bind,
  generateDigitalLook: api.generate,
  fetchDigitalGeneration: api.poll,
}))
const subject = (): DigitalSubject => ({
  id: 'person-one',
  name: '真实成员',
  kind: 'human',
  relation: '家人',
  gender: 'unknown',
  traits: '',
  revision: 3,
  state: 'active',
  mainAssetId: null,
  assets: [],
  looks: [],
  history: [],
})
const library = (subjects = [subject()]): DigitalLibrary => ({
  subjects,
  binding: { subjectId: null, versionId: null, revision: 0 },
  profile: { gender: 'unknown', revision: 0 },
  capability: { referenceImage: false, message: '当前执行器未验证参考图能力' },
})
const options = { global: { stubs: { DigitalAssetImage: true, teleport: true } } }
beforeEach(() => {
  session = reactive({ userId: 'member-one' })
  localStorage.clear()
  vi.resetAllMocks()
  api.list.mockResolvedValue(library())
  api.patch.mockImplementation(async (_id, input) => ({
    ...subject(),
    ...input,
    revision: input.expectedRevision + 1,
  }))
})
describe('数字成员图库持久化与并发', () => {
  it('删除默认版本需确认，隐藏后可恢复，并保留正在编辑的候选草稿', async () => {
    const item = subject()
    item.looks = [
      {
        id: 'look',
        name: '本人形象',
        style: '',
        revision: 2,
        versions: [
          {
            id: 'version',
            number: 1,
            state: 'confirmed',
            assetIds: ['photo'],
            portraitAssetId: null,
            createdAt: '',
          },
        ],
      },
    ]
    const lib = library([item])
    lib.binding = { subjectId: item.id, versionId: 'version', revision: 1 }
    api.list.mockResolvedValue(lib)
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    await wrapper.findAll('.tabs button')[2]!.trigger('click')
    await wrapper.get('.look-form input').setValue('尚未保存的新形象')
    const deletion = () => wrapper.findAll('.version button').find((b) => b.text() === '删除版本')!
    await deletion().trigger('click')
    expect(api.deleteVersion).not.toHaveBeenCalled()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '取消')!
      .trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    const removed = JSON.parse(JSON.stringify(item)) as DigitalSubject
    removed.looks[0]!.revision = 3
    removed.looks[0]!.versions[0]!.state = 'deleted'
    api.deleteVersion.mockResolvedValue(removed)
    api.list.mockResolvedValue({
      ...library([removed]),
      binding: { subjectId: item.id, versionId: null, revision: 2 },
    })
    await deletion().trigger('click')
    expect(wrapper.get('[role="dialog"]').text()).toContain('会清除该默认设置')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '确认删除')!
      .trigger('click')
    await flushPromises()
    expect(api.deleteVersion).toHaveBeenCalledWith('version', 2)
    expect(wrapper.findAll('.version')).toHaveLength(0)
    expect(wrapper.get('.look-form input').element).toHaveProperty('value', '尚未保存的新形象')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '已删除版本（1）')!
      .trigger('click')
    expect(wrapper.findAll('.version button').map((button) => button.text())).toEqual(['恢复版本'])
    expect(wrapper.text()).toContain('已删除')
    api.restoreVersion.mockResolvedValue({ ...item, looks: [{ ...item.looks[0]!, revision: 4 }] })
    await wrapper
      .findAll('.version button')
      .find((b) => b.text() === '恢复版本')!
      .trigger('click')
    await flushPromises()
    expect(api.restoreVersion).toHaveBeenCalledWith('version', 3)
    expect(wrapper.text()).toContain('已确认')
    expect(wrapper.text()).toContain('设为小记默认')
    wrapper.unmount()
  })
  it('拖入多张照片沿用上传用途，失败文件保留并可重试', async () => {
    const first = new File(['one'], '照片一.jpg', { type: 'image/jpeg' })
    const second = new File(['two'], '照片二.png', { type: 'image/png' })
    const uploaded = {
      id: 'uploaded-one',
      name: first.name,
      role: 'portrait',
      url: '',
      width: 100,
      height: 100,
      createdAt: '',
    }
    api.upload
      .mockResolvedValueOnce(uploaded)
      .mockRejectedValueOnce(new Error('传输失败'))
      .mockResolvedValueOnce({ ...uploaded, id: 'uploaded-two', name: second.name })
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    await wrapper.findAll('.tabs button')[1]!.trigger('click')
    await wrapper.get('select[aria-label="上传照片用途"]').setValue('portrait')
    const transfer = { types: ['Files'], files: [first, second] }
    await wrapper.get('.upload').trigger('dragenter', { dataTransfer: transfer })
    expect(wrapper.get('.upload').classes()).toContain('upload-dragging')
    await wrapper.get('.upload').trigger('drop', { dataTransfer: transfer })
    await flushPromises()
    expect(api.upload).toHaveBeenNthCalledWith(1, 'person-one', first, 'portrait')
    expect(api.upload).toHaveBeenNthCalledWith(2, 'person-one', second, 'portrait')
    expect(wrapper.text()).toContain('照片二.png：传输失败')
    expect(wrapper.get('.upload').classes()).not.toContain('upload-dragging')
    await wrapper.get('.error.state button').trigger('click')
    await flushPromises()
    expect(api.upload).toHaveBeenLastCalledWith('person-one', second, 'portrait')
    expect(wrapper.findAll('.asset')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('传输失败')
    wrapper.unmount()
  })
  it('仅上传形象图片时可将其选为封面并作为来源保存候选', async () => {
    const item = subject()
    item.assets = [
      {
        id: 'portrait-one',
        name: '上传形象',
        role: 'portrait',
        url: '/api/digital-assets/portrait-one/raw',
        width: 100,
        height: 100,
        createdAt: '2026-10-07',
      },
    ]
    api.list.mockResolvedValue(library([item]))
    api.look.mockResolvedValue({
      id: 'portrait-look',
      name: '上传形象候选',
      style: '',
      revision: 1,
      versions: [
        {
          id: 'portrait-version',
          number: 1,
          state: 'candidate',
          assetIds: ['portrait-one'],
          portraitAssetId: 'portrait-one',
          createdAt: '2026-10-07',
        },
      ],
    })
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    await wrapper.findAll('.tabs button')[2]!.trigger('click')
    await wrapper.get('.look-form input').setValue('上传形象候选')
    await wrapper.get('.look-form select').setValue('portrait-one')
    await wrapper.get('.look-form .actions button.primary').trigger('click')
    await flushPromises()
    expect(api.look).toHaveBeenCalledWith('person-one', {
      name: '上传形象候选',
      style: '',
      assetIds: ['portrait-one'],
      portraitAssetId: 'portrait-one',
    })
    expect(wrapper.text()).toContain('候选 · 待确认')
    wrapper.unmount()
  })
  it('已归档成员仍可读取并显式恢复，不能重新绑定本人', async () => {
    api.list.mockResolvedValue(library([{ ...subject(), state: 'archived' }]))
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    expect(wrapper.findAll('.member')).toHaveLength(0)
    await wrapper.findAll('.filters button')[4]!.trigger('click')
    await wrapper.get('.member').trigger('click')
    expect(wrapper.text()).toContain('恢复成员')
    expect(wrapper.text()).not.toContain('这是本人')
    await wrapper.get('.savebar .actions button').trigger('click')
    await flushPromises()
    expect(api.patch).toHaveBeenCalledWith(
      'person-one',
      expect.objectContaining({ state: 'active', expectedRevision: 3 }),
    )
    wrapper.unmount()
  })
  it('恢复新版本草稿保留目标和旧CAS，显式rebase后仍添加到原形象', async () => {
    const item = subject()
    item.looks = [{ id: 'original-look', name: '原形象', style: '', revision: 4, versions: [] }]
    api.list.mockResolvedValue(library([item]))
    api.version.mockResolvedValue(item.looks[0])
    rememberDigitalDraft('member-one', item.id, {
      form: {
        name: item.name,
        kind: item.kind,
        relation: item.relation,
        gender: item.gender,
        traits: item.traits,
      },
      expectedRevision: 3,
      look: {
        name: '原形象',
        style: '',
        assetIds: ['photo-one'],
        portraitAssetId: null,
        lookId: 'original-look',
        expectedRevision: 2,
      },
    })
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    await wrapper.findAll('.tabs button')[2]!.trigger('click')
    await wrapper.get('.look-form .actions button.primary').trigger('click')
    expect(api.version).not.toHaveBeenCalled()
    expect(readDigitalDraft('member-one', item.id)?.look.expectedRevision).toBe(2)
    await wrapper.get('.conflict button').trigger('click')
    await wrapper.get('.look-form .actions button.primary').trigger('click')
    await flushPromises()
    expect(api.version).toHaveBeenCalledWith('original-look', {
      assetIds: ['photo-one'],
      portraitAssetId: null,
      expectedRevision: 4,
    })
    expect(api.look).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('读取失败展示重试，不能当作空图库创建成员', async () => {
    api.list.mockRejectedValueOnce(new Error('读取失败'))
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    expect(wrapper.text()).toContain('读取失败')
    expect(wrapper.text()).not.toContain('还没有数字成员')
    expect(wrapper.get('header button').attributes('disabled')).toBeDefined()
    await wrapper.get('.state button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.member')).toHaveLength(1)
    wrapper.unmount()
  })
  it('恢复旧草稿不更新CAS版本，显式解决冲突后才可提交', async () => {
    rememberDigitalDraft('member-one', 'person-one', {
      form: {
        name: '本机称呼',
        kind: 'human',
        relation: '家人',
        gender: 'male',
        traits: '本机特征',
      },
      expectedRevision: 2,
      look: { name: '', style: '', assetIds: [], portraitAssetId: null },
    })
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    expect(wrapper.text()).toContain('账号资料已更新')
    expect(wrapper.get('.form input').element).toHaveProperty('value', '本机称呼')
    await wrapper.get('.savebar button.primary').trigger('click')
    expect(api.patch).not.toHaveBeenCalled()
    expect(readDigitalDraft('member-one', 'person-one')?.expectedRevision).toBe(2)
    await wrapper.get('.conflict button').trigger('click')
    await wrapper.get('.savebar button.primary').trigger('click')
    await flushPromises()
    expect(api.patch).toHaveBeenCalledWith(
      'person-one',
      expect.objectContaining({ name: '本机称呼', expectedRevision: 3, gender: 'male' }),
    )
    wrapper.unmount()
  })
  it('409保存冲突保留当前表单，并显示账号当前值', async () => {
    api.patch.mockRejectedValueOnce(Object.assign(new Error('版本冲突'), { status: 409 }))
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    await wrapper.get('.form input').setValue('尚未保存的称呼')
    api.list.mockResolvedValueOnce(library([{ ...subject(), name: '其他设备称呼', revision: 4 }]))
    await wrapper.get('.savebar button.primary').trigger('click')
    await flushPromises()
    expect(wrapper.get('.form input').element).toHaveProperty('value', '尚未保存的称呼')
    expect(wrapper.text()).toContain('其他设备称呼')
    expect(readDigitalDraft('member-one', 'person-one')?.expectedRevision).toBe(3)
    wrapper.unmount()
  })
  it('切换账号时清空图库与表单，迟到读取不能泄露前一成员', async () => {
    let done!: (value: DigitalLibrary) => void
    api.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve
        }),
    )
    const wrapper = mount(DigitalMembersView, options)
    session.userId = 'member-two'
    await flushPromises()
    done(library([{ ...subject(), name: '旧账号私有人物' }]))
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧账号私有人物')
    wrapper.unmount()
  })
  it('创建候选时明确引用照片，候选不能直接设为默认', async () => {
    const item = subject()
    item.assets = [
      {
        id: 'photo-one',
        name: '上传照片',
        role: 'reference',
        url: '/api/digital-assets/photo-one/raw',
        width: 100,
        height: 100,
        createdAt: '2026-10-07',
      },
    ]
    api.list.mockResolvedValue(library([item]))
    api.look.mockResolvedValue({
      id: 'look-one',
      name: '自然形象',
      style: '',
      revision: 1,
      versions: [
        {
          id: 'version-one',
          number: 1,
          state: 'candidate',
          assetIds: ['photo-one'],
          portraitAssetId: null,
          createdAt: '2026-10-07',
        },
      ],
    })
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()
    await wrapper.get('.member').trigger('click')
    await wrapper.findAll('.tabs button')[2]!.trigger('click')
    await wrapper.get('.look-form input').setValue('自然形象')
    await wrapper.get('.references button').trigger('click')
    await wrapper.get('.look-form .actions button.primary').trigger('click')
    await flushPromises()
    expect(api.look).toHaveBeenCalledWith('person-one', {
      name: '自然形象',
      style: '',
      assetIds: ['photo-one'],
      portraitAssetId: null,
    })
    expect(wrapper.text()).toContain('候选 · 待确认')
    expect(wrapper.text()).not.toContain('设为小记默认')
    expect(wrapper.text()).not.toContain('根据参考照片生成')
    wrapper.unmount()
  })

  it('E7：正常态清除底部常驻隔离声明横幅，异常能力态仅展示轻量异常提示', async () => {
    const enabledLib = library()
    enabledLib.capability = {
      referenceImage: true,
      message: '本机参考图生成已启用；候选形象需要人工确认',
    }
    api.list.mockResolvedValueOnce(enabledLib)
    const normalWrapper = mount(DigitalMembersView, options)
    await flushPromises()
    expect(normalWrapper.text()).not.toContain('原照片与形象素材仅当前账号可读')
    expect(normalWrapper.find('.capability').exists()).toBe(false)
    expect(normalWrapper.find('.capability-alert').exists()).toBe(false)
    const primaryButtons = normalWrapper.findAll('button.primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toContain('新建成员')
    normalWrapper.unmount()

    const disabledLib = library()
    disabledLib.capability = {
      referenceImage: false,
      message: '当前执行器未验证参考图能力',
    }
    api.list.mockResolvedValueOnce(disabledLib)
    const warnWrapper = mount(DigitalMembersView, options)
    await flushPromises()
    expect(warnWrapper.text()).not.toContain('原照片与形象素材仅当前账号可读')
    expect(warnWrapper.find('.capability-alert').exists()).toBe(true)
    expect(warnWrapper.get('.capability-alert').text()).toContain('当前执行器未验证参考图能力')
    warnWrapper.unmount()
  })

  it('E7：非输入态 / 聚焦成员搜索、Esc 清空恢复全量，详情态 Esc 返回且卸载清理监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const second: DigitalSubject = { ...subject(), id: 'pet-one', name: '小橘猫', kind: 'pet' }
    api.list.mockResolvedValue(library([subject(), second]))
    const wrapper = mount(DigitalMembersView, options)
    await flushPromises()

    const search = wrapper.get<HTMLInputElement>('input[type="search"]')
    const focusSpy = vi.spyOn(search.element, 'focus')
    const slashEvent = new KeyboardEvent('keydown', { key: '/', cancelable: true })
    window.dispatchEvent(slashEvent)
    expect(slashEvent.defaultPrevented).toBe(true)
    expect(focusSpy).toHaveBeenCalledTimes(1)

    await search.setValue('小橘猫')
    expect(wrapper.findAll('.member')).toHaveLength(1)
    await search.trigger('keydown.esc')
    expect(search.element.value).toBe('')
    expect(wrapper.findAll('.member')).toHaveLength(2)

    // 打开成员详情，非输入态 Esc 返回图库
    await wrapper.get('.member').trigger('click')
    expect(wrapper.find('.detail').exists()).toBe(true)
    const escBack = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    window.dispatchEvent(escBack)
    await flushPromises()
    expect(escBack.defaultPrevented).toBe(true)
    expect(wrapper.find('.detail').exists()).toBe(false)
    expect(wrapper.findAll('.member')).toHaveLength(2)

    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    removeSpy.mockRestore()
  })
})
