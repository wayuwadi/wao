import { describe, expect, it } from 'vitest'
import { parseTodoQuickNlp } from '@/utils/todoQuickNlp'

describe('todoQuickNlp 自然语言实时解析', () => {
  // 2026-12-30 为周三
  const today = '2026-12-30'

  it('识别相对日期（今天/明天/后天/大后天）与优先级并剥离修饰词', () => {
    const r1 = parseTodoQuickNlp('明天下午 3 点交周报 P1', today)
    expect(r1.date).toMatchObject({ raw: '明天', label: '明天', due: '2026-12-31' })
    expect(r1.priority).toMatchObject({ raw: 'P1', label: 'P1', priority: 'P1' })
    expect(r1.cleanedTitle).toBe('下午 3 点交周报')

    expect(parseTodoQuickNlp('今天对齐方案', today).date?.due).toBe('2026-12-30')
    expect(parseTodoQuickNlp('后天发版', today).date?.due).toBe('2027-01-01')
    expect(parseTodoQuickNlp('大后天复盘', today).date?.due).toBe('2027-01-02')
  })

  it('识别本周与下周星期以及裸「下周」', () => {
    // 2026-12-30 周三 -> 周五为 2027-01-01，周一为 2027-01-04
    expect(parseTodoQuickNlp('周五交评审材料', today).date).toMatchObject({ label: '周五', due: '2027-01-01' })
    expect(parseTodoQuickNlp('周一例会', today).date).toMatchObject({ label: '周一', due: '2027-01-04' })
    expect(parseTodoQuickNlp('下周三回归测试', today).date).toMatchObject({ label: '下周三', due: '2027-01-06' })
    expect(parseTodoQuickNlp('下周日总结', today).date).toMatchObject({ label: '下周日', due: '2027-01-10' })
    expect(parseTodoQuickNlp('下周整理文档', today).date).toMatchObject({ label: '下周', due: '2027-01-04' })
  })

  it('识别 M月D日 与 M/D，已过日期自动顺延至次年并拒绝非法日期', () => {
    expect(parseTodoQuickNlp('12月31日年终盘点', today).date).toMatchObject({ label: '12月31日', due: '2026-12-31' })
    expect(parseTodoQuickNlp('1月5日启动新迭代', today).date).toMatchObject({ label: '1月5日', due: '2027-01-05' })
    expect(parseTodoQuickNlp('3/15 续费域名', today).date).toMatchObject({ label: '3月15日', due: '2027-03-15' })
    expect(parseTodoQuickNlp('2月30日无效日期', today).date).toBeNull()
    expect(parseTodoQuickNlp('13/45 无效日期', today).date).toBeNull()
  })

  it('识别 P0-P3（不区分大小写）与中文优先级词（紧急/高优/重要），不误匹配英文单词', () => {
    expect(parseTodoQuickNlp('修复线上故障 p0', today).priority).toMatchObject({ priority: 'P0', label: 'P0' })
    expect(parseTodoQuickNlp('紧急处理回滚', today)).toMatchObject({
      priority: expect.objectContaining({ priority: 'P0', raw: '紧急' }),
      cleanedTitle: '处理回滚',
    })
    expect(parseTodoQuickNlp('高优 审核设计稿', today)).toMatchObject({
      priority: expect.objectContaining({ priority: 'P1', raw: '高优' }),
      cleanedTitle: '审核设计稿',
    })
    expect(parseTodoQuickNlp('重要 客户回访', today).priority?.priority).toBe('P1')
    expect(parseTodoQuickNlp('升级 HTTP2 与 APP1 配置', today).priority).toBeNull()
  })

  it('支持按单项撤销识别，被撤销的词回归标题不再剥离；仅含修饰词时保留原标题避免空标题', () => {
    const dismissedDate = parseTodoQuickNlp('明天交周报 P1', today, { dateRaw: '明天' })
    expect(dismissedDate.date).toBeNull()
    expect(dismissedDate.priority?.priority).toBe('P1')
    expect(dismissedDate.cleanedTitle).toBe('明天交周报')

    const dismissedPr = parseTodoQuickNlp('明天交周报 P1', today, { priorityRaw: 'P1' })
    expect(dismissedPr.date?.due).toBe('2026-12-31')
    expect(dismissedPr.priority).toBeNull()
    expect(dismissedPr.cleanedTitle).toBe('交周报 P1')

    const onlyToken = parseTodoQuickNlp('明天', today)
    expect(onlyToken.date?.due).toBe('2026-12-31')
    expect(onlyToken.cleanedTitle).toBe('明天')
  })
})
