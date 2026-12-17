export type WatermarkMode = 'auto' | 'footer' | 'corner' | 'manual'
export interface Rectangle { x: number; y: number; width: number; height: number }
// 以预览页左上角为原点，坐标和宽高均为 0～1 的比例，页码从 1 开始。
export interface Selection extends Rectangle { page: number }
export type WatermarkRequest =
  | { file: File; mode: Exclude<WatermarkMode, 'manual'> }
  | { file: File; mode: 'manual'; selections: Selection[]; allPages: boolean }
export type WatermarkPage =
  | { kind: 'footer' | 'corner' | 'layer'; preview?: Blob }
  | { kind: 'manual'; count: number; removedLayer: boolean }
  | { kind: 'skipped'; reason: string }
export interface WatermarkResult { pages: WatermarkPage[]; bytes: ArrayBuffer | null }

export const watermarkLimits = {
  fileMiB: 40, pages: 100, pixels: 24_000_000, side: 16384, seconds: 90, selections: 30, previewSide: 2000,
} as const

export function validateWatermarkFile(file: Pick<File, 'name' | 'size'>) {
  if (!/\.pdf$/i.test(file.name)) throw new Error('请选择 PDF 文件。')
  if (!file.size) throw new Error('文件为空，请重新选择 PDF。')
  if (file.size > watermarkLimits.fileMiB * 1024 * 1024) {
    throw new Error(`文件超过 ${watermarkLimits.fileMiB} MiB，请拆分后再试。`)
  }
}

export function validateSelections(selections: Selection[], pages: number) {
  if (!Array.isArray(selections) || !selections.length || selections.length > watermarkLimits.selections) {
    throw new Error(`请框选 1～${watermarkLimits.selections} 个区域。`)
  }
  for (const { page, x, y, width, height } of selections) {
    if (!Number.isInteger(page) || page < 1 || page > pages
      || ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
      || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
      throw new Error('选框超出页面范围，请重新框选。')
    }
  }
}

// PDF 的原点在左下角，页面的 Rotate 为顺时针旋转角。预览取 CropBox 和 MediaBox 的交集。
export function selectionToPdf(area: Rectangle, media: Rectangle, crop: Rectangle, rotation: number): Rectangle {
  const left = Math.max(media.x, crop.x), bottom = Math.max(media.y, crop.y)
  const width = Math.min(media.x + media.width, crop.x + crop.width) - left
  const height = Math.min(media.y + media.height, crop.y + crop.height) - bottom
  if (width <= 0 || height <= 0) throw new Error('页面裁剪范围无效，请检查原文件。')
  const { x, y, width: w, height: h } = area
  function rect(u: number, v: number, a: number, b: number) {
    return { x: left + u * width, y: bottom + v * height, width: a * width, height: b * height }
  }
  switch ((rotation % 360 + 360) % 360) {
    case 0: return rect(x, 1 - y - h, w, h)
    case 90: return rect(y, x, h, w)
    case 180: return rect(1 - x - w, y, w, h)
    case 270: return rect(1 - y - h, 1 - x - w, h, w)
    default: throw new Error('不支持此页面的旋转角度。')
  }
}

export function containsRect(outer: Rectangle, inner: Rectangle) {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
}
