import { describe, expect, it } from 'vitest'
import { plainPreview } from '@/utils/plainPreview'

describe('plainPreview：把 Markdown 摘要清洗成纯文本预览', () => {
  it('去掉行内代码反引号但保留代码文字，包括被截断末尾的孤立反引号', () => {
    expect(plainPreview('已由 `WAO-研发负责人（24h）` 完成并合入 `origin/main`，提交 `')).toBe(
      '已由 WAO-研发负责人（24h）完成并合入 origin/main，提交',
    )
  })

  it('去掉加粗、斜体、删除线标记，保留文字', () => {
    expect(plainPreview('这个路线**非常可行**，而且~~很慢~~但是*值得*做')).toBe('这个路线非常可行，而且很慢但是值得做')
    expect(plainPreview('__加粗__ 与 _斜体_')).toBe('加粗 与 斜体')
  })

  it('链接只保留文字，图片保留 alt 或 [图片]', () => {
    expect(plainPreview('见 [GitHub PR](https://github.com/wayuwadi/wao/pull/290)，已合入')).toBe('见 GitHub PR，已合入')
    expect(plainPreview('截图 ![登录页](https://x.test/a.png) 与 ![](https://x.test/b.png)')).toBe('截图 登录页 与 [图片]')
  })

  it('被截断未闭合的链接、括号、加粗和 HTML 标签不会露出半截语法', () => {
    expect(plainPreview('挂在 [【小狮达-REQ26120321】POS购买套餐（商品查询与透出）](it')).toBe(
      '挂在【小狮达-REQ26120321】POS购买套餐（商品查询与透出）',
    )
    expect(plainPreview('详情见 [GitHub PR](https://github.com/wayuwadi/wa')).toBe('详情见 GitHub PR')
    expect(plainPreview('详情见 [GitHub PR')).toBe('详情见 GitHub PR')
    expect(plainPreview('这个路线**非常可行，而且')).toBe('这个路线非常可行，而且')
    expect(plainPreview('结论 <span class="x">好</span> <div cla')).toBe('结论 好')
  })

  it('去掉标题、分隔线、引用、列表符号，换行折叠成单个空格', () => {
    const md = '### 一、目标\n---\n> 引用一句\n- 第一项\n* 第二项\n3. 第三项\n\n\n结尾'
    expect(plainPreview(md)).toBe('一、目标 引用一句 第一项 第二项 3. 第三项 结尾')
  })

  it('换行已被折叠的场景（--- ### 夹在一行里）同样清洗', () => {
    expect(plainPreview('帮你整理好了完整规划。 --- ### 一、目标三机算')).toBe('帮你整理好了完整规划。 一、目标三机算')
  })

  it('去掉围栏代码标记与表格管道符，任务列表复选框', () => {
    expect(plainPreview('```ts\nconst a = 1\n```')).toBe('const a = 1')
    expect(plainPreview('| 名称 | 状态 |\n| --- | --- |\n| A | 完成 |')).toBe('名称 状态 A 完成')
    expect(plainPreview('- [ ] 待办一\n- [x] 待办二')).toBe('待办一 待办二')
  })

  it('不误伤正常文本里的星号、方括号、编号和下划线', () => {
    expect(plainPreview('5 * 3 = 15，2*3*4 = 24')).toBe('5 * 3 = 15，2*3*4 = 24')
    expect(plainPreview('[图片] 请看 #123 与 REQ_26120_A，用法 a_b_c')).toBe('[图片] 请看 #123 与 REQ_26120_A，用法 a_b_c')
    expect(plainPreview('文件 [REQ-1] 已提交；价格 ¥10 * 2')).toBe('文件 [REQ-1] 已提交；价格 ¥10 * 2')
    expect(plainPreview('第 1 点 (见附录) 与 [注]')).toBe('第 1 点 (见附录) 与 [注]')
  })

  it('支持 HTML 标签与实体、转义字符', () => {
    expect(plainPreview('<p>你好&nbsp;<b>世界</b> &amp; 大家</p>')).toBe('你好 世界 & 大家')
    expect(plainPreview('\\*不是斜体\\* 与 \\[括号\\]')).toBe('*不是斜体* 与 [括号]')
  })

  it('空值返回空串；maxLength 超出时按字符省略', () => {
    expect(plainPreview(undefined)).toBe('')
    expect(plainPreview(null)).toBe('')
    expect(plainPreview('  \n  ')).toBe('')
    expect(plainPreview('一二三四五六七八九十', 5)).toBe('一二三四五…')
    expect(plainPreview('一二三', 5)).toBe('一二三')
  })

  it('还原老板示例中的三段原始摘要，并收紧中文括号/引号与汉字之间的多余空格', () => {
    expect(
      plainPreview('这个路线**非常可行，而且比 WAO 迁移收益更大**——我刚把当前 `能良研发主管` 的全部依赖逐一摸了一遍。\n---\n### 一、目标三机算'),
    ).toBe('这个路线非常可行，而且比 WAO 迁移收益更大——我刚把当前 能良研发主管 的全部依赖逐一摸了一遍。 一、目标三机算')
    expect(
      plainPreview('点击左侧主导航「知识库」图标默认打开「小记」已由 `WAO-研发负责人（24h）` 完成并合入 `origin/main` （[GitHub PR](https://github.com/wayuwadi/wao/pull/290)，提交 `'),
    ).toBe('点击左侧主导航「知识库」图标默认打开「小记」已由 WAO-研发负责人（24h）完成并合入 origin/main（GitHub PR，提交')
    expect(
      plainPreview('均已作为附件挂在 [【小狮达-REQ26120321】POS购买套餐（商品查询与透出）](it'),
    ).toBe('均已作为附件挂在【小狮达-REQ26120321】POS购买套餐（商品查询与透出）')
    expect(plainPreview('打开 `「小记」` 面板与 `『草图』` 目录')).toBe('打开「小记」面板与『草图』目录')
  })
})
