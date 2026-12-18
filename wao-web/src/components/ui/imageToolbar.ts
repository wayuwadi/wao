export function imageToolbar(options: {
  anchor: HTMLElement
  enabled: () => boolean
  change: (attrs: Record<string, unknown>) => void
  dimensions: (anchor: HTMLElement, focusName?: boolean) => void
  rotate?: () => void
  preview?: () => void
  close: () => void
}) {
  const dom = document.createElement('span')
  dom.className = 'image-inline-toolbar'
  dom.setAttribute('role', 'group')
  dom.setAttribute('aria-label', '图片设置')
  dom.contentEditable = 'false'

  const scrollTopBound = () => {
    let cur = options.anchor.parentElement
    while (cur && cur !== document.body) {
      const overflowY = getComputedStyle(cur).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        return Math.max(8, cur.getBoundingClientRect().top + 4)
      }
      cur = cur.parentElement
    }
    return 8
  }

  const position = () => {
    const anchor = options.anchor.getBoundingClientRect()
    const parent = options.anchor.parentElement?.getBoundingClientRect()
    const rect = dom.getBoundingClientRect()
    if (!parent || !rect.width) return
    const left = Math.max(8, parent.left)
    const right = Math.min(window.innerWidth - 8, parent.right)
    dom.style.maxWidth = `${Math.max(1, Math.min(460, right - left))}px`
    const width = dom.getBoundingClientRect().width
    dom.style.left = `${Math.max(left, Math.min(anchor.left, right - width)) - anchor.left}px`
    const height = rect.height || 38
    const below = anchor.top - height - 10 < scrollTopBound()
    dom.classList.toggle('toolbar-below', below)
  }

  let frame = 0
  const schedulePosition = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(position)
  }
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedulePosition) : null
  observer?.observe(dom)
  observer?.observe(options.anchor)
  window.addEventListener('resize', schedulePosition)

  const addButton = (
    parent: HTMLElement,
    html: string,
    label: string,
    title: string,
    action: (button: HTMLButtonElement) => void,
    extraClass = '',
  ) => {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = extraClass ? `image-toolbar-btn ${extraClass}` : 'image-toolbar-btn'
    el.innerHTML = html
    el.setAttribute('aria-label', label)
    el.title = title
    el.addEventListener('mousedown', event => event.preventDefault())
    el.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      if (options.enabled()) action(el)
    })
    parent.append(el)
    return el
  }

  const addSep = () => {
    const sep = document.createElement('span')
    sep.className = 'image-toolbar-sep'
    sep.setAttribute('aria-hidden', 'true')
    dom.append(sep)
  }

  if (options.rotate) {
    addButton(
      dom,
      '<i class="ri-anticlockwise-2-line" aria-hidden="true"></i>',
      '旋转图片',
      '向右旋转 90°',
      () => options.rotate?.(),
    )
  }

  addButton(
    dom,
    '<i class="ri-ruler-line" aria-hidden="true"></i><span>宽高</span>',
    '设置图片尺寸',
    '设置宽高与比例',
    button => options.dimensions(button, false),
    'image-toolbar-labeled',
  )

  addButton(
    dom,
    '<span class="image-toolbar-ratio" aria-hidden="true">1:1</span>',
    '恢复图片原尺寸',
    '恢复原尺寸',
    () => options.change({ width: null, height: null }),
  )

  addSep()

  addButton(
    dom,
    '<i class="ri-file-list-2-line" aria-hidden="true"></i><span>描述</span>',
    '编辑图片描述',
    '编辑图片描述与名称',
    button => options.dimensions(button, true),
    'image-toolbar-labeled',
  )

  addSep()

  let currentAlign = ''
  const alignMenu = document.createElement('details')
  alignMenu.className = 'image-toolbar-dropdown image-align-menu'
  const alignSummary = document.createElement('summary')
  alignSummary.className = 'image-toolbar-btn image-toolbar-dropdown-trigger'
  alignSummary.setAttribute('aria-label', '图片对齐')
  alignSummary.title = '图片对齐'
  const alignIcon = document.createElement('i')
  alignIcon.className = 'ri-align-left'
  alignIcon.setAttribute('aria-hidden', 'true')
  const alignCaret = document.createElement('i')
  alignCaret.className = 'ri-arrow-down-s-line image-toolbar-caret'
  alignCaret.setAttribute('aria-hidden', 'true')
  alignSummary.append(alignIcon, alignCaret)
  alignSummary.addEventListener('mousedown', event => event.preventDefault())
  alignMenu.append(alignSummary)

  const alignPanel = document.createElement('span')
  alignPanel.className = 'image-toolbar-popover image-align-popover'
  alignMenu.append(alignPanel)

  const alignButtons: Record<'left' | 'center' | 'right', HTMLButtonElement> = {
    left: addButton(
      alignPanel,
      '<i class="ri-align-left" aria-hidden="true"></i><span>左对齐</span>',
      '图片左对齐',
      '左对齐',
      () => {
        options.change({ align: currentAlign === 'left' ? null : 'left' })
        alignMenu.open = false
      },
      'image-popover-item',
    ),
    center: addButton(
      alignPanel,
      '<i class="ri-align-center" aria-hidden="true"></i><span>居中</span>',
      '图片居中',
      '居中对齐',
      () => {
        options.change({ align: currentAlign === 'center' ? null : 'center' })
        alignMenu.open = false
      },
      'image-popover-item',
    ),
    right: addButton(
      alignPanel,
      '<i class="ri-align-right" aria-hidden="true"></i><span>右对齐</span>',
      '图片右对齐',
      '右对齐',
      () => {
        options.change({ align: currentAlign === 'right' ? null : 'right' })
        alignMenu.open = false
      },
      'image-popover-item',
    ),
  }
  dom.append(alignMenu)

  const border = document.createElement('details')
  border.className = 'image-toolbar-dropdown image-border-menu'
  const summary = document.createElement('summary')
  summary.className = 'image-toolbar-btn image-toolbar-labeled image-toolbar-dropdown-trigger'
  summary.setAttribute('aria-label', '图片边框')
  summary.title = '图片样式与边框'
  summary.innerHTML = '<i class="ri-checkbox-multiple-blank-line" aria-hidden="true"></i><span>样式</span><i class="ri-arrow-down-s-line image-toolbar-caret" aria-hidden="true"></i>'
  summary.addEventListener('mousedown', event => event.preventDefault())
  border.append(summary)
  dom.append(border)

  alignMenu.addEventListener('toggle', () => {
    if (alignMenu.open) border.open = false
  })
  border.addEventListener('toggle', () => {
    if (border.open) alignMenu.open = false
  })

  const fields = document.createElement('span')
  fields.className = 'image-toolbar-popover image-border-fields'
  border.append(fields)

  const select = (
    parent: HTMLElement,
    shortLabel: string,
    ariaLabel: string,
    values: [string, string][],
    change: (value: string) => void,
  ) => {
    const field = document.createElement('label')
    const caption = document.createElement('span')
    caption.textContent = shortLabel
    const input = document.createElement('select')
    input.setAttribute('aria-label', ariaLabel)
    for (const [value, text] of values) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = text
      input.append(option)
    }
    input.addEventListener('change', () => {
      if (options.enabled()) change(input.value)
    })
    field.append(caption, input)
    parent.append(field)
    return input
  }

  const width = select(
    fields,
    '粗细',
    '图片边框粗细',
    [['0', '无边框'], ...Array.from({ length: 8 }, (_, i): [string, string] => [String(i + 1), `${i + 1} px`])],
    value => options.change({ borderWidth: Number(value) }),
  )
  const style = select(
    fields,
    '样式',
    '图片边框样式',
    [['solid', '实线'], ['dashed', '虚线']],
    value => options.change({ borderStyle: value }),
  )
  const color = select(
    fields,
    '颜色',
    '图片边框颜色',
    [
      ['', '跟随正文'],
      ['#1f2329', '黑色'],
      ['#646a73', '灰色'],
      ['#d83931', '红色'],
      ['#de7802', '橙色'],
      ['#2ea121', '绿色'],
      ['#245bdb', '蓝色'],
      ['#6425d0', '紫色'],
    ],
    value => options.change({ borderColor: value || null }),
  )

  if (options.preview) {
    addSep()
    addButton(
      dom,
      '<i class="ri-fullscreen-line" aria-hidden="true"></i>',
      '全屏查看',
      '全屏查看',
      () => options.preview?.(),
    )
  }

  dom.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      alignMenu.open = false
      border.open = false
      options.close()
    }
  })

  return {
    dom,
    position: schedulePosition,
    closePopovers() {
      alignMenu.open = false
      border.open = false
    },
    destroy() {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', schedulePosition)
    },
    update(attrs: Record<string, unknown>) {
      dom.hidden = !options.enabled()
      const borderWidth = Number(attrs.borderWidth || 0)
      width.value = String(borderWidth)
      style.value = String(attrs.borderStyle || 'solid')
      color.value = String(attrs.borderColor || '')
      summary.classList.toggle('active', borderWidth > 0)
      currentAlign = String(attrs.align || '')
      alignIcon.className = currentAlign === 'center'
        ? 'ri-align-center'
        : currentAlign === 'right'
          ? 'ri-align-right'
          : 'ri-align-left'
      alignSummary.classList.toggle('active', !!currentAlign)
      for (const key of ['left', 'center', 'right'] as const) {
        const active = currentAlign === key
        alignButtons[key].classList.toggle('active', active)
        alignButtons[key].setAttribute('aria-pressed', String(active))
      }
      schedulePosition()
    },
  }
}
