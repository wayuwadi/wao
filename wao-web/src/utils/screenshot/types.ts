export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export interface SnapWindowRect extends Rect {
  title?: string
  owner?: string
  active?: boolean
}

export interface SnapElementNode extends Rect {
  role?: string
  subrole?: string
}

export interface SnapElementRect extends SnapElementNode {
  parents?: SnapElementNode[]
}

export interface SnapHierarchyNode extends Rect {
  kind: 'element' | 'window' | 'screen'
  label: string
  role?: string
  subrole?: string
  semantic?: boolean
}

export interface SnapTarget extends Rect {
  kind: 'element' | 'window' | 'screen'
  label: string
  role?: string
  subrole?: string
  levelIndex?: number
  levelCount?: number
}

export type AnnotationTool =
  | 'select'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'brush'
  | 'marker'
  | 'mosaic'
  | 'blur'
  | 'text'
  | 'step'
  | 'zoom'
  | 'polyline'
  | 'erase'
  | 'cover'

export type ColorFormatMode = 'hex' | 'rgb' | 'hsl' | 'hsv'

export interface Ink {
  pattern: 'solid' | 'dash' | 'dot'
  arrow: 'solid' | 'open' | 'double' | 'reverse'
  radius: number
  oval: boolean
  alpha: number
  background: string
  outline: string
  outlineWidth: number
  magnification: number
}

export interface Artwork {
  original: string
  width: number
  height: number
  items: AnnotationItem[]
}

export interface AnnotationBase {
  ink?: Ink
  angle?: number
  zoom?: number
  id: string
  tool: Exclude<AnnotationTool, 'select' | 'erase'>
  color: string
  strokeWidth: number
}

export interface ShapeAnnotation extends AnnotationBase {
  tool: 'rect' | 'ellipse' | 'arrow' | 'line' | 'mosaic' | 'blur' | 'zoom' | 'cover'
  rect: Rect
  start: Point
  end: Point
}

export interface PathAnnotation extends AnnotationBase {
  tool: 'brush' | 'marker' | 'polyline'
  points: Point[]
}

export interface TextAnnotation extends AnnotationBase {
  tool: 'text'
  point: Point
  text: string
  fontSize: number
}

export interface StepAnnotation extends AnnotationBase {
  tool: 'step'
  point: Point
  number: number
  radius: number
}

export type AnnotationItem =
  | ShapeAnnotation
  | PathAnnotation
  | TextAnnotation
  | StepAnnotation

export interface OcrLine {
  barcode?: boolean
  text: string
  confidence: number
  x: number
  y: number
  width: number
  height: number
}

export interface OcrResult {
  text: string
  lines: OcrLine[]
  faces?: Rect[]
}

export interface ScreenshotPermissions {
  screen: boolean
  accessibility: boolean
  platform: 'macos' | 'windows' | 'web' | 'unknown'
}

export type CaptureMode = 'scroll' | 'gif' | 'ocr'

export interface ScreenshotSessionInfo {
  initialMode?: CaptureMode
  lastRect?: Rect
  preset?: string
  chatDraft?: boolean
  historyCount?: number
  sessionId: string
  displayIndex: number
  targetMode: 'free' | 'return' | 'reference' | 'note'
  x: number
  y: number
  width: number
  height: number
  pixelWidth: number
  pixelHeight: number
  scale: number
  isCursorDisplay: boolean
  cursorX: number
  cursorY: number
  windows: SnapWindowRect[]
  imageUrl: string
  permissions: ScreenshotPermissions
}

export type ScreenshotFinishAction = 'copy' | 'save' | 'pin' | 'return' | 'reference' | 'note' | 'task' | 'devtask' | 'ai'

export interface PinInfo {
  border?: boolean
  group?: string
  opacity?: number
  artwork?: Artwork
  animated?: boolean
  pinId: string
  kind: 'image' | 'text'
  width: number
  height: number
  alwaysOnTop: boolean
  allSpaces: boolean
  text?: string | null
  imageUrl?: string | null
  platform: 'macos' | 'windows' | 'web'
}

export interface RegionRequest {
  action: 'begin' | 'frame' | 'scroll' | 'finish' | 'discard' | 'back'
  axis?: 'vertical' | 'horizontal'
  alternateScroll?: boolean
  scrollStep?: number
  sessionId: string
  displayIndex: number
  mode?: 'scroll' | 'gif' | 'mp4'
  maxEdge?: number
  speed?: number
  rect?: Rect
  cursor?: boolean
}

export interface DesktopOverlayBridge {
  region?(args: RegionRequest): Promise<ArrayBuffer>
  library?(args: Record<string,unknown>): Promise<unknown>
  history?(index: number): Promise<ArrayBuffer>
  onPin?(callback: () => void): Promise<() => void>
  getSession(sessionId: string, displayIndex: number): Promise<ScreenshotSessionInfo>
  refresh?(sessionId: string, displayIndex: number, delay: number): Promise<SnapWindowRect[]>
  hitElement(sessionId: string, displayIndex: number, x: number, y: number): Promise<SnapElementRect | null>
  lookup?(text: string): Promise<void>
  ocr(pngBase64: string): Promise<OcrResult>
  copyText(text: string): Promise<void>
  finish(args: {
    sessionId: string
    displayIndex: number
    action: ScreenshotFinishAction
    brief?: string
    download?: boolean
    checkpoint?: boolean
    artwork?: Artwork
    asFile?: boolean
    quick?: boolean
    live?: boolean
    pngBase64: string
    screenX: number
    screenY: number
    width: number
    height: number
  }): Promise<void>
  cancel(sessionId: string): Promise<void>
  openPermissionSettings(kind: 'screen' | 'accessibility'): Promise<void>
}

export interface DesktopPinBridge {
  onChange?(f: (data: { op: string; value: number; name: string }) => void): Promise<() => void>
  onLayout?(f: () => void): Promise<() => void>
  getPin(pinId: string): Promise<PinInfo>
  runAction(args: { pinId: string; action: string; [key: string]: unknown }): Promise<Record<string, unknown>>
  copyText(text: string): Promise<void>
  setWindowSize(width: number, height: number, anchor?: Point): Promise<void>
  startDragging(): Promise<void>
}
