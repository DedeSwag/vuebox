import { blankJpegFooter, mcuSize } from './jpegFooter.ts'

type Strip = Pick<ImageData, 'width' | 'height' | 'data'>
interface Area { x: number; y: number; width: number; height: number }

// 只搜索页底中央。相同尺寸的横幅可能出现在不同宽度的扫描图上。
export function findScanFooter({ width, height, data }: Strip): Area | undefined {
  if (width < 480 || height < width * 0.09) return
  const start = Math.floor(width * 0.23), end = Math.ceil(width * 0.78)
  const top = Math.max(0, height - Math.round(width * 0.095))
  let left = end, right = start, first = height, last = top
  for (let y = top; y < height; y++) {
    for (let x = start; x < end; x++) {
      const i = (y * width + x) * 4
      if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) >= 180) continue
      left = Math.min(left, x)
      right = Math.max(right, x + 1)
      first = Math.min(first, y)
      last = Math.max(last, y + 1)
    }
  }
  const w = right - left, h = last - first
  // 以横幅中心定位，用横幅自身的高度核对宽高比和下方留白。
  const center = (left + right) / 2
  if (h < 20 || w < width * 0.33 || w > width * 0.54 || Math.abs(center - width / 2) > width * 0.018
    || w / h < 10.5 || w / h > 11.9 || height - last < h * 0.4 || height - last > h) return

  // 只接受白底孤立横幅，浅灰的页脚、线条或签字靠近边界时也跳过。
  const pad = Math.ceil(width * 0.006)
  if (first - pad < top || last + pad > height) return
  for (let y = first - pad; y < last + pad; y++) {
    for (let x = left - pad; x < right + pad; x++) {
      if (x >= left - 2 && x < right + 2 && y >= first - 2 && y < last + 2) continue
      const i = (y * width + x) * 4
      if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 215) return
    }
  }

  // 各区间相对于检测出的墨迹边界，分别核对图标、品牌字、分隔线和两组标语。
  function coverage(x1: number, x2: number, y1: number, y2: number, turquoise = false) {
    let hits = 0, count = 0
    for (let y = Math.round(h * y1); y < Math.round(h * y2); y++) {
      for (let x = Math.round(w * x1); x < Math.round(w * x2); x++) {
        const i = ((first + y) * width + left + x) * 4
        const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!
        count++
        if (turquoise ? g > 120 && b > 110 && g - r > 75 && b - r > 60 : Math.max(r, g, b) < 180) hits++
      }
    }
    return hits / count
  }
  const logo = coverage(0, 0.089, 0, 0.8)
  const brand = coverage(0.1, 0.45, 0.1, 0.9)
  const slogans = [coverage(0.534, 0.76, 0.18, 0.82), coverage(0.78, 1, 0.18, 0.82)]
  if (logo < 0.55 || logo > 0.9 || coverage(0, 0.089, 0.85, 0.97, true) < 0.55
    || brand < 0.22 || brand > 0.6 || coverage(0.46, 0.48, 0, 1) > 0.02
    || coverage(0.49, 0.505, 0.1, 0.9) < 0.08 || coverage(0.51, 0.53, 0, 1) > 0.02
    || slogans.some(ratio => ratio < 0.15 || ratio > 0.5)) return
  return { x: left - pad, y: first - pad, width: w + pad * 2, height: h + pad * 2 }
}

// 框内必须变为白底，框外（包括两侧页码及上方相邻像素）必须完全相同。
export function verifyCleanFooter(before: Strip, after: Strip, area: Area) {
  if (after.width !== before.width || after.height !== before.height) return false
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      const i = (y * before.width + x) * 4
      const inside = x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height
      for (let c = i; c < i + 3; c++) {
        if (inside ? after.data[c]! < 250 : before.data[c] !== after.data[c]) return false
      }
    }
  }
  return true
}

export async function cleanScanFooter(jpeg: Uint8Array<ArrayBuffer>, width: number, height: number) {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error('当前浏览器无法处理扫描图，请使用新版浏览器。')
  }
  const strip = Math.min(height, Math.ceil(width * 0.1) + mcuSize * 2)
  const offset = height - strip
  const canvas = new OffscreenCanvas(width, strip)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('无法读取扫描图，请更换浏览器或拆分文件。')

  async function readStrip(bytes: Uint8Array<ArrayBuffer>) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }), { colorSpaceConversion: 'none' })
    try {
      if (bitmap.width !== width || bitmap.height !== height) return
      context!.drawImage(bitmap, 0, -offset)
      return context!.getImageData(0, 0, width, strip)
    } finally { bitmap.close() }
  }

  const before = await readStrip(jpeg)
  const area = before && findScanFooter(before)
  if (!before || !area) return
  const startY = Math.floor((offset + area.y) / mcuSize) * mcuSize
  const bytes = blankJpegFooter(jpeg, width, height, startY)
  if (!bytes) return
  const preview = new OffscreenCanvas(480, Math.round(480 * area.height / area.width))
  const thumb = preview.getContext('2d')
  if (!thumb) throw new Error('无法生成预览，请更换浏览器后重试。')
  thumb.drawImage(canvas, area.x, area.y, area.width, area.height, 0, 0, preview.width, preview.height)

  const after = await readStrip(bytes)
  if (!after || !verifyCleanFooter(before, after, area)) return
  return { bytes, preview: await preview.convertToBlob() }
}
