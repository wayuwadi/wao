import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'

// Apply the same small renderer hook to the locked development and production distributions.
// Fail on an unexpected distribution so a dependency update cannot silently drop highlights.
const packageRoot = new URL('../node_modules/@excalidraw/excalidraw/', import.meta.url)
const modulePath = new URL('../src/utils/drawingTextStyle.mjs', import.meta.url)
const importLine = 'import {paintStyledText,styleSvgText} from "./wao-drawing-text-style.mjs";\n'
const toolbars = [
  ['dist/dev/index.js', 'renderTopRightUI?.(device.editor.isMobile, appState)',
    'renderTopRightUI?.(device.editor.isMobile, appState, name => actionManager.executeAction(actionManager.actions[name], "ui"))'],
  ['dist/prod/index.js', 'm?.(E.editor.isMobile,o),!o.viewModeEnabled',
    'm?.(E.editor.isMobile,o,name=>e.executeAction(e.actions[name],"ui")),!o.viewModeEnabled'],
]
const targets = [
  { path: 'dist/dev/chunk-4FTI6OG3.js',
    canvas: ['for (let index = 0; index < lines.length; index++) {\n          context.fillText(',
      'if (!paintStyledText(context, element, lines, horizontalOffset, lineHeightPx, verticalOffset, rtl)) for (let index = 0; index < lines.length; index++) {\n          context.fillText('],
    svg: ['node.appendChild(text);\n        }\n        const g = maybeWrapNodesInFrameClipPath(',
      'node.appendChild(text);\n        }\n        styleSvgText(node, element, lines);\n        const g = maybeWrapNodesInFrameClipPath('] },
  { path: 'dist/prod/chunk-K2UTITRG.js',
    canvas: ['for(let U=0;U<s.length;U++)n.fillText(s[U],d,U*c+l);',
      'if(!paintStyledText(n,e,s,d,c,l,i))for(let U=0;U<s.length;U++)n.fillText(s[U],d,U*c+l);'],
    svg: ['y.appendChild(_)}let N=eo(e,g,[y],s.frameRendering,t);',
      'y.appendChild(_)}styleSvgText(y,e,w);let N=eo(e,g,[y],s.frameRendering,t);'] },
]

for (const { path, canvas, svg } of targets) {
  const file = new URL(path, packageRoot)
  let code = readFileSync(file, 'utf8')
  if (!code.startsWith(importLine)) {
    for (const [before, after] of [canvas, svg]) {
      if (code.split(before).length !== 2) throw new Error(`Excalidraw text renderer changed: ${path}`)
      code = code.replace(before, after)
    }
    writeFileSync(file, importLine + code)
  }
  copyFileSync(modulePath, new URL('./wao-drawing-text-style.mjs', file))
}

for (const [path, before, after] of toolbars) {
  const file = new URL(path, packageRoot)
  const code = readFileSync(file, 'utf8')
  if (code.includes(after)) continue
  if (code.split(before).length !== 2) throw new Error(`Excalidraw selection toolbar changed: ${path}`)
  writeFileSync(file, code.replace(before, after))
}

const controls = new URL('./excalidraw-text-controls.mjs', import.meta.url)
const controlsImport = 'import {FontSizeControls,StrokePicker,installTextActions,removeTextPreview,syncTextPreview} from "./wao-text-controls.mjs";\n'
const editors = [
  { path: 'dist/dev/index.js', actions: 'actionChangeStrokeColor,actionChangeFontSize,newElementWith,CaptureUpdateAction',
    hooks: [
      ['ColorPicker,\n      {\n        topPicks: DEFAULT_ELEMENT_STROKE_PICKS', 'StrokePicker,\n      {\n        Picker: ColorPicker, topPicks: DEFAULT_ELEMENT_STROKE_PICKS'],
      ['ButtonIconSelect,\n      {\n        group: "font-size"', 'FontSizeControls,\n      {\n        Presets: ButtonIconSelect, label: t("labels.fontSize"), group: "font-size"'],
      ['editable.scrollTop = 0;', 'editable.scrollTop = 0; syncTextPreview(editable, updatedTextElement);'],
      ['unbindOnScroll();\n    editable.remove();', 'unbindOnScroll();\n    removeTextPreview(editable); editable.remove();'],
      ['.appendChild(editable);', '.appendChild(editable); syncTextPreview(editable, element);'],
    ] },
  { path: 'dist/prod/index.js', actions: 'U2,K2,q,L',
    hooks: [
      ['ae(Pa,{topPicks:hl,palette:ih,type:"elementStroke"', 'ae(StrokePicker,{Picker:Pa,topPicks:hl,palette:ih,type:"elementStroke"'],
      ['ae(eo,{group:"font-size"', 'ae(FontSizeControls,{Presets:eo,label:g("labels.fontSize"),group:"font-size"'],
      ['d.scrollTop=0,sa()', 'd.scrollTop=0,syncTextPreview(d,O),sa()'],
      ['N(),G(),d.remove()', 'N(),G(),removeTextPreview(d),d.remove()'],
      ['.excalidraw-textEditorContainer").appendChild(d)', '.excalidraw-textEditorContainer").appendChild(d),syncTextPreview(d,n)'],
    ] },
]
for (const { path, actions, hooks } of editors) {
  const file = new URL(path, packageRoot)
  let code = readFileSync(file, 'utf8')
  if (!code.startsWith(controlsImport)) {
    for (const [before, after] of hooks) {
      if (code.split(before).length !== 2) throw new Error(`Excalidraw text controls changed: ${path} (${before})`)
      code = code.replace(before, after)
    }
    writeFileSync(file, controlsImport + code + `\ninstallTextActions(${actions});\n`)
  }
  copyFileSync(controls, new URL('./wao-text-controls.mjs', file))
}

// Keep the upstream placement and container-growth logic. Only replace its plain
// measurements when typography actually changes the size of the rendered text.
function patchHooks(path, hooks) {
  const file = new URL(path, packageRoot)
  let code = readFileSync(file, 'utf8')
  for (const [before, after] of hooks) {
    if (code.includes(after)) continue
    if (code.split(before).length !== 2) throw new Error(`Excalidraw rich text hook changed: ${path} (${before})`)
    code = code.replace(before, after)
  }
  writeFileSync(file, code)
}
const metricsImport = 'import {richTextMetrics} from "./wao-drawing-text-style.mjs";\n'
patchHooks(targets[0].path, [
  [importLine, importLine + metricsImport],
  ['const metrics = measureText(\n    boundTextUpdates.text,', 'const rich = richTextMetrics(textElement, getFontString(textElement), maxWidth);\n  if (rich) boundTextUpdates.text = rich.text;\n  const metrics = rich ?? measureText(\n    boundTextUpdates.text,'],
  ['const metrics = measureText(\n        text,\n        getFontString(textElement)', 'const rich = richTextMetrics(textElement, getFontString(textElement), maxWidth);\n      if (rich) text = rich.text;\n      const metrics = rich ?? measureText(\n        text,\n        getFontString(textElement)'],
  ['(element, elementsMap, nextText) => {\n  let { width: nextWidth, height: nextHeight } = measureText(', '(element, elementsMap, nextText, rich) => {\n  let { width: nextWidth, height: nextHeight } = rich ?? measureText('],
  ['const prevMetrics = measureText(\n      element.text,', 'const prevMetrics = rich ? element : measureText(\n      element.text,'],
  ['text = textElement.text) => {\n  if (textElement.isDeleted)', 'text = textElement.originalText) => {\n  if (textElement.isDeleted)'],
  ['if (container || !textElement.autoResize) {\n    text = wrapText(', 'const rich = richTextMetrics(textElement, getFontString(textElement), container ? getBoundTextMaxWidth(container, textElement) : textElement.autoResize ? undefined : textElement.width, text);\n  if (rich) text = rich.text;\n  else if (container || !textElement.autoResize) {\n    text = wrapText('],
  ['getAdjustedDimensions(textElement, elementsMap, text);', 'getAdjustedDimensions(textElement, elementsMap, text, rich);'],
])
patchHooks(targets[1].path, [
  [importLine, importLine + metricsImport],
  ['let a=ht(i.text,Ee(e),e.lineHeight);if(e.autoResize', 'let rich=richTextMetrics(e,Ee(e),o);if(rich)i.text=rich.text;let a=rich??ht(i.text,Ee(e),e.lineHeight);if(e.autoResize'],
  ['let p=ht(a,Ee(i),i.lineHeight);s=p.height', 'let rich=richTextMetrics(i,Ee(i),c);if(rich)a=rich.text;let p=rich??ht(a,Ee(i),i.lineHeight);s=p.height'],
  ['Gb=(e,t,n)=>{let{width:r,height:o}=ht(', 'Gb=(e,t,n,rich)=>{let{width:r,height:o}=rich??ht('],
  ['let c=ht(e.text,Ee(e),e.lineHeight),l=P2', 'let c=rich?e:ht(e.text,Ee(e),e.lineHeight),l=P2'],
  ['Ga=(e,t,n,r=e.text)=>{if(e.isDeleted)return;(t||!e.autoResize)', 'Ga=(e,t,n,r=e.originalText)=>{if(e.isDeleted)return;let rich=richTextMetrics(e,Ee(e),t?Tt(t,e):e.autoResize?undefined:e.width,r);if(rich)r=rich.text;else (t||!e.autoResize)'],
  ['let o=Gb(e,n,r);return{text:r', 'let o=Gb(e,n,r,rich);return{text:r'],
])
const richImport = 'import {rebaseTextStyle} from "./wao-drawing-text-style.mjs";\nimport {createTextInput} from "./wao-rich-input.mjs";\n'
for (const [index, { path, actions }] of editors.entries()) {
  const dev = index === 0
  patchHooks(path, [
    [controlsImport, controlsImport + richImport],
    dev ? ['originalText: nextOriginalText,\n              isDeleted:', '...rebaseTextStyle(_element, nextOriginalText), originalText: nextOriginalText,\n              isDeleted:']
      : ['q(s,{originalText:a,isDeleted:l??s.isDeleted', 'q(s,{...rebaseTextStyle(s,a),originalText:a,isDeleted:l??s.isDeleted'],
    dev ? ['const editable = document.createElement("textarea");', 'const editable = createTextInput(element);']
      : ['d=document.createElement("textarea");d.dir="auto"', 'd=createTextInput(n);d.dir="auto"'],
    dev ? ['Presets: ButtonIconSelect, label: t("labels.fontSize")', 'app, Presets: ButtonIconSelect, label: t("labels.fontSize")']
      : ['Presets:eo,label:g("labels.fontSize")', 'app:r,Presets:eo,label:g("labels.fontSize")'],
    [`installTextActions(${actions});`, `installTextActions(${actions},${dev ? 'redrawTextBoundingBox' : 'Ue'});`],
  ])
  copyFileSync(new URL('./excalidraw-rich-input.mjs', import.meta.url), new URL('./wao-rich-input.mjs', new URL(path, packageRoot)))
}

const backgroundActionImport = 'import {backgroundPicks,displayedBackground,extraBackground,installObjectBackground} from "./wao-object-background.mjs";\n'
const backgroundRenderImport = 'import {frameBackdrop,paintFrameBackdrop,svgFrameBackdrop} from "./wao-object-background.mjs";\n'
for (const [index, { path }] of editors.entries()) {
  const dev = index === 0
  const install = dev ? 'installTextActions(actionChangeStrokeColor,actionChangeFontSize,newElementWith,CaptureUpdateAction,redrawTextBoundingBox);' : 'installTextActions(U2,K2,q,L,Ue);'
  patchHooks(path, [
    [richImport, richImport + backgroundActionImport],
    [install, install + '\n' + (dev ? 'installObjectBackground(actionChangeBackgroundColor,newElementWith,hasBackground,CaptureUpdateAction);' : 'installObjectBackground(H2,q,vr,L);')],
    dev ? ['targetElements.some((element) => hasBackground(element.type));', 'targetElements.some((element) => hasBackground(element.type) || extraBackground(element.type));']
      : ['Lu=(e,o)=>vr(e.activeTool.type)||o.some(t=>vr(t.type))', 'Lu=(e,o)=>vr(e.activeTool.type)||o.some(t=>vr(t.type)||extraBackground(t.type))'],
    dev ? ['topPicks: DEFAULT_ELEMENT_BACKGROUND_PICKS,', 'topPicks: backgroundPicks,'] : ['topPicks:fl,palette:ah', 'topPicks:backgroundPicks,palette:ah'],
    dev ? ['(element) => element.backgroundColor,\n          true,', 'displayedBackground,\n          true,'] : ['color:gt(e,o,n=>n.backgroundColor,!0', 'color:gt(e,o,displayedBackground,!0'],
    dev ? ['children: t("labels.background")', 'children: "背景色"'] : ['children:g("labels.background")', 'children:"背景色"'],
    dev ? ['label: t("labels.background")', 'label: "背景色"'] : ['label:g("labels.background")', 'label:"背景色"'],
  ])
  copyFileSync(new URL('./excalidraw-object-background.mjs', import.meta.url), new URL('./wao-object-background.mjs', new URL(path, packageRoot)))
}
patchHooks(targets[0].path, [
  [metricsImport, metricsImport + backgroundRenderImport],
  ['const inFrameGroupsMap = /* @__PURE__ */ new Map();', 'const paintedFrames = new Set();\n  const inFrameGroupsMap = /* @__PURE__ */ new Map();'],
  ['const frameId = element.frameId || appState.frameToHighlight?.id;\n      if (isTextElement(element)', 'const backdrop = frameBackdrop(element, elementsMap, paintedFrames);\n      if (backdrop) paintFrameBackdrop(context, backdrop, appState, getRenderOpacity(backdrop, null, renderConfig.elementsPendingErasure, renderConfig.pendingFlowchartNodes), FRAME_STYLE.radius);\n      const frameId = element.frameId || appState.frameToHighlight?.id;\n      if (isTextElement(element)'],
  ['elements.filter((el) => !isIframeLikeElement(el)).forEach((element) => {\n    if (!element.isDeleted) {', 'const paintedFrames = new Set();\n  elements.filter((el) => !isIframeLikeElement(el)).forEach((element) => {\n    if (!element.isDeleted) {\n      const backdrop = frameBackdrop(element, elementsMap, paintedFrames);\n      if (backdrop) svgFrameBackdrop(svgRoot, backdrop, renderConfig, FRAME_STYLE.radius);'],
])
patchHooks(targets[1].path, [
  [metricsImport, metricsImport + backgroundRenderImport],
  ['let b=new Map;o.filter(E=>!gt(E)).forEach(E=>{try{let g=', 'let paintedFrames=new Set,b=new Map;o.filter(E=>!gt(E)).forEach(E=>{try{let backdrop=frameBackdrop(E,n,paintedFrames);if(backdrop)paintFrameBackdrop(p,backdrop,a,Pm(backdrop,null,s.elementsPendingErasure,s.pendingFlowchartNodes),Pe.radius);let g='],
  ['q2=(e,t,n,r,o,i)=>{r&&(e.filter(a=>!gt(a)).forEach(a=>{if(!a.isDeleted){', 'q2=(e,t,n,r,o,i)=>{let paintedFrames=new Set;r&&(e.filter(a=>!gt(a)).forEach(a=>{if(!a.isDeleted){let backdrop=frameBackdrop(a,t,paintedFrames);if(backdrop)svgFrameBackdrop(r,backdrop,i,Pe.radius);'],
])

const familyImport = 'import {DrawingFontPicker,installDrawingFontAction} from "./wao-font-family.mjs";\n'
for (const [index, { path }] of editors.entries()) {
  const dev = index === 0
  const install = dev ? 'installObjectBackground(actionChangeBackgroundColor,newElementWith,hasBackground,CaptureUpdateAction);' : 'installObjectBackground(H2,q,vr,L);'
  patchHooks(path, [
    [backgroundActionImport, backgroundActionImport + familyImport],
    [install, install + '\n' + (dev ? 'installDrawingFontAction(actionChangeFontFamily);' : 'installDrawingFontAction(X2);')],
    dev ? ['FontPicker,\n        {\n          isOpened: appState.openPopup', 'DrawingFontPicker,\n        { app, state: appState, families: FONT_FAMILY, Popover: Popover5, List: FontPickerList, Presets: ButtonIconSelect, choices: DEFAULT_FONTS,\n          isOpened: appState.openPopup']
      : ['ae(Hy,{isOpened:o.openPopup', 'ae(DrawingFontPicker,{app:t,state:o,families:Kr,Popover:zy,List:Ry,Presets:eo,choices:Uy,isOpened:o.openPopup'],
  ])
  copyFileSync(new URL('./excalidraw-font-family.mjs', import.meta.url), new URL('./wao-font-family.mjs', new URL(path, packageRoot)))
}

for (const [index, { path }] of editors.entries()) {
  patchHooks(path, [
    [familyImport, familyImport + 'import {pickTextLink} from "./wao-drawing-text-style.mjs";\n'],
    index === 0
      ? ['this.props?.onPointerUp?.(activeTool, pointerDownState);', 'this.props?.onPointerUp?.(activeTool, pointerDownState, childEvent, () => pickTextLink(this, pointerDownState, getElementAbsoluteCoords));']
      : ['this.props?.onPointerUp?.(s,t),', 'this.props?.onPointerUp?.(s,t,r,()=>pickTextLink(this,t,yt)),'],
  ])
}

// Imported screenshots often contain small text. Keep the original bytes when they
// already fit the editor's file budget. Larger files retain the native resize path.
for (const [index, { path }] of editors.entries()) {
  patchHooks(path, [index === 0
    ? ['imageFile = await resizeImageFile(imageFile, {', 'if (imageFile.size > MAX_ALLOWED_FILE_BYTES) imageFile = await resizeImageFile(imageFile, {']
    : ['t=await wa(t,{maxWidthOrHeight:Lh})', 't.size>Zd&&(t=await wa(t,{maxWidthOrHeight:Lh}))']])
}

// Double-clicking inside an empty transparent shape also edits its bound label.
// Alt-double-click still requests independent text.
for (const [index, { path }] of editors.entries()) {
  const dev = index === 0
  const flowImport = 'import {insideFlowShape} from "./wao-flow.mjs";\n'
  const linkImport = 'import {pickTextLink} from "./wao-drawing-text-style.mjs";\n'
  patchHooks(path, [
    [linkImport, linkImport + flowImport],
    dev ? ['if (hasBoundTextElement(container) || !isTransparent(container.backgroundColor)', 'if (insideFlowShape(container, sceneX, sceneY) || hasBoundTextElement(container) || !isTransparent(container.backgroundColor)']
      : ['if(s&&(ut(s)||!Jr(s.backgroundColor)', 'if(s&&(insideFlowShape(s,n,i)||ut(s)||!Jr(s.backgroundColor)'],
  ])
  copyFileSync(new URL('./excalidraw-flow.mjs', import.meta.url), new URL('./wao-flow.mjs', new URL(path, packageRoot)))
  const cylinderImport = 'import {databasePath} from "./wao-flow.mjs";\n'
  patchHooks(targets[index].path, [
    [backgroundRenderImport, backgroundRenderImport + cylinderImport],
    dev ? ['let shape;\n      if (element.roundness) {\n        const w = element.width;',
      'let shape;\n      if (element.customData?.waoFlow === "database") return generator.path(databasePath(element), generateRoughOptions(element, true));\n      if (element.roundness) {\n        const w = element.width;']
      : ['case"embeddable":{let i;if(e.roundness){let a=e.width', 'case"embeddable":{let i;if(e.customData?.waoFlow==="database")return t.path(databasePath(e),rt(e,!0));if(e.roundness){let a=e.width'],
  ])
}

// WAO owns only display scheduling. Keep native files, insertion, export and
// uninstrumented editors intact. Verify the pinned development and production builds.
patchHooks(editors[0].path, [
  ['this.props.onChange?.(elements, this.state, this.files);',
    'this.props.onChange?.(elements, this.state, this.files, this.scene.getSceneNonce());'],
  ['const uncachedImageElements = imageElements.filter(',
    'if (this.props.onChange?.waoImages?.(this)) return;\n      const uncachedImageElements = imageElements.filter('],
])
patchHooks(editors[1].path, [
  ['this.props.onChange?.(n,this.state,this.files)', 'this.props.onChange?.(n,this.state,this.files,this.scene.getSceneNonce())'],
  ['let n=t.filter(i=>!i.isDeleted&&!this.imageCache.has(i.fileId));',
    'if(this.props.onChange?.waoImages?.(this))return;let n=t.filter(i=>!i.isDeleted&&!this.imageCache.has(i.fileId));'],
])
patchHooks(targets[0].path, [
  ['drawImagePlaceholder(element, context);', 'if (!renderConfig.imageCache.waoPaint?.(element, context)) drawImagePlaceholder(element, context);'],
])
patchHooks(targets[1].path, [
  ['else Fm(e,n);break}default:if(k(e))', 'else if(!r.imageCache.waoPaint?.(e,n))Fm(e,n);break}default:if(k(e))'],
])

// Smooth true cubic Bézier + tapered branch rendering for WAO mind map edges (Canvas + SVG export).
const mindMapImport = 'import {mindMapEdgeShapes} from "./wao-mindmap.mjs";\n'
for (const [index, { path }] of targets.entries()) {
  const dev = index === 0
  const cylinderImport = 'import {databasePath} from "./wao-flow.mjs";\n'
  patchHooks(path, [
    [cylinderImport, cylinderImport + mindMapImport],
    dev
      ? [
          'case "line":\n    case "arrow": {\n      let shape;\n      const options = generateRoughOptions(element);',
          'case "line":\n    case "arrow": {\n      const waoMindMapEdge = mindMapEdgeShapes(element, generator, generateRoughOptions);\n      if (waoMindMapEdge) return waoMindMapEdge;\n      let shape;\n      const options = generateRoughOptions(element);',
        ]
      : [
          'case"line":case"arrow":{let i,a=rt(e),s=e.points.length?e.points:[u(0,0)];',
          'case"line":case"arrow":{let waoEdge=mindMapEdgeShapes(e,t,rt);if(waoEdge)return waoEdge;let i,a=rt(e),s=e.points.length?e.points:[u(0,0)];',
        ],
  ])
  copyFileSync(new URL('./excalidraw-mindmap.mjs', import.meta.url), new URL('./wao-mindmap.mjs', new URL(path, packageRoot)))
}
