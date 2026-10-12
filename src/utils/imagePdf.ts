export type PdfPageSize = 'a4' | 'custom'
export type PdfOrientation = 'portrait' | 'landscape'
export type PdfFit = 'contain' | 'cover'
export interface ImagePdfOptions {
  pageSize: PdfPageSize
  width: number
  height: number
  orientation: PdfOrientation
  fit: PdfFit
  margin: number
}
export interface ImagePdfRequest { files: File[]; options: ImagePdfOptions }
export interface ImagePdfResult { bytes: ArrayBuffer; pages: number }
export const imagePdfLimits = { files: 50, fileBytes: 15 * 1024 * 1024, totalBytes: 80 * 1024 * 1024, pixels: 24_000_000, side: 16384, renderSide: 2400 } as const

export function validatePdfImage(file: { name: string; type: string; size: number }) {
  if (!/\.(jpe?g|png|webp|gif)$/i.test(file.name) || (file.type && !/^image\/(jpeg|png|webp|gif)$/i.test(file.type))) {
    throw new Error('格式不支持，请选择 JPG、PNG、WebP 或 GIF 图片。')
  }
  if (!file.size) throw new Error('图片文件为空，请重新选择。')
  if (file.size > imagePdfLimits.fileBytes) throw new Error('图片超过 15 MiB，请先压缩图片后重试。')
}

export function validatePdfDimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error('图片尺寸无效，请重新选择。')
  if (width * height > imagePdfLimits.pixels || Math.max(width, height) > imagePdfLimits.side) {
    throw new Error('图片过大，请使用 2400 万像素以内、单边不超过 16384 像素的图片。')
  }
}

export function pdfPage(options: ImagePdfOptions) {
  if (!['a4', 'custom'].includes(options.pageSize)) throw new Error('请选择 A4 或自定义页面尺寸。')
  if (!['portrait', 'landscape'].includes(options.orientation)) throw new Error('请选择有效的页面方向。')
  if (!['contain', 'cover'].includes(options.fit)) throw new Error('请选择有效的图片适配模式。')
  const width = options.pageSize === 'a4' ? 210 : options.width
  const height = options.pageSize === 'a4' ? 297 : options.height
  if (![width, height].every(value => Number.isFinite(value) && value >= 20 && value <= 1000)) {
    throw new Error('自定义宽高需在 20～1000 mm 之间。')
  }
  const short = Math.min(width, height), long = Math.max(width, height)
  if (!Number.isFinite(options.margin) || options.margin < 0 || options.margin * 2 >= short) {
    throw new Error(`页边距需大于等于 0，且小于页面短边的一半（${short / 2} mm）。`)
  }
  return {
    width: options.orientation === 'portrait' ? short : long,
    height: options.orientation === 'portrait' ? long : short,
    margin: options.margin,
  }
}

export function pdfImagePlacement(width: number, height: number, options: ImagePdfOptions) {
  validatePdfDimensions(width, height)
  const page = pdfPage(options)
  const availableWidth = page.width - 2 * page.margin, availableHeight = page.height - 2 * page.margin
  const scale = (options.fit === 'contain' ? Math.min : Math.max)(availableWidth / width, availableHeight / height)
  return { x: (page.width - width * scale) / 2, y: (page.height - height * scale) / 2, width: width * scale, height: height * scale }
}

export function movePdfImage<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items]
  if (![from, to].every(index => Number.isInteger(index) && index >= 0 && index < items.length) || from === to) return next
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}
