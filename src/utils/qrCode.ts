export type QrLevel = 'L' | 'M' | 'Q' | 'H'
export interface QrRequest { text: string; level: QrLevel }
export interface QrMatrix { size: number; data: Uint8Array }
// These are image content colors, independent of the application's theme.
export const qrDefaults = { foreground: '#000000', background: '#FFFFFF' } as const
export const maxQrCharacters = 7089
export const maxLogoBytes = 5 * 1024 * 1024

export function normalizeQrColor(value: string, fallback: string): string {
  const hex = value.trim().replace(/^#/, '')
  if (/^[\da-f]{6}$/i.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[\da-f]{3}$/i.test(hex)) return `#${[...hex].map(char => char + char).join('').toUpperCase()}`
  return fallback
}

export function qrGeometry(modules: number, size: number) {
  if (!Number.isInteger(size) || size < 128 || size > 512) throw new Error('二维码尺寸需为 128～512 px 的整数。')
  const scale = Math.floor(size / (modules + 8))
  if (scale < 1) throw new Error(`当前内容较多，请将尺寸调至至少 ${modules + 8} px，或缩短内容。`)
  return { scale, offset: Math.floor((size - modules * scale) / 2), symbolSize: modules * scale }
}

/** Integer-sized modules and a quiet zone of at least four modules, at the exact requested PNG size. */
export function qrPixels(matrix: QrMatrix, size: number, foreground: string, background: string) {
  const { scale, offset } = qrGeometry(matrix.size, size)
  const rgb = (value: string) => [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16))
  const dark = rgb(normalizeQrColor(foreground, qrDefaults.foreground))
  const light = rgb(normalizeQrColor(background, qrDefaults.background))
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = Math.floor((y - offset) / scale), column = Math.floor((x - offset) / scale)
      const inside = row >= 0 && row < matrix.size && column >= 0 && column < matrix.size
      const color = inside && matrix.data[row * matrix.size + column] ? dark : light
      const index = (y * size + x) * 4
      data[index] = color[0]!
      data[index + 1] = color[1]!
      data[index + 2] = color[2]!
      data[index + 3] = 255
    }
  }
  return data
}

export function qrLogoLayout(modules: number, size: number, percent: number, width: number, height: number) {
  if (!Number.isFinite(percent) || percent < 10 || percent > 25) throw new Error('Logo 大小需为 10%～25%。')
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error('Logo 图片尺寸无效。')
  const { symbolSize } = qrGeometry(modules, size)
  const box = Math.max(4, Math.floor(symbolSize * percent / 100))
  const ratio = (box - 4) / Math.max(width, height)
  return { box, left: (size - box) / 2, width: width * ratio, height: height * ratio }
}

export function validateQrLogo(file: { size: number; type: string; name: string }) {
  if (!file.size) throw new Error('Logo 图片为空，请重新选择。')
  if (file.size > maxLogoBytes) throw new Error('Logo 图片最大支持 5 MiB。')
  if (file.type ? !/^image\/(png|jpeg|webp|gif|bmp|avif|x-icon|vnd\.microsoft\.icon)$/i.test(file.type) : !/\.(png|jpe?g|webp|gif|bmp|avif|ico)$/i.test(file.name)) {
    throw new Error('请选择 PNG、JPEG、WebP 等位图图片。')
  }
}
