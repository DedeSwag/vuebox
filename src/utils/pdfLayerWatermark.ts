import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'
import type { Rectangle } from './pdfWatermark.ts'

const key = PDFName.of

export function readDrawing(stream: unknown) {
  if (!(stream instanceof PDFRawStream) || stream.getContentsSize() > 4096) return
  const filter = stream.dict.lookup(key('Filter'))
  if (filter && filter !== key('FlateDecode')) return
  const bytes = decodePDFRawStream(stream).getBytes(4097)
  if (bytes.length > 4096) return
  return new TextDecoder().decode(bytes).trim().replace(/\s+/g, ' ')
}

// 右下角图案从左到右为二维码、带青色底边的 CS 图标和深色品牌字。
// 按图内相对位置核对，避免把其他应用标注为 /Watermark 的印章或页码当成目标。
function readBadge(form: PDFRawStream) {
  const resources = form.dict.lookup(key('Resources'))
  const objects = resources instanceof PDFDict && resources.lookup(key('XObject'))
  if (!(objects instanceof PDFDict) || objects.keys().length !== 1) return
  // 仅允许矩阵、图形状态、空文本设置和一次图片绘制，避免移除含其他文字或图形的 Form。
  const drawing = readDrawing(form)
  const draw = drawing && /^(?:(?:q|cm|BT|ET|Tf|TL|\/[\w.-]+|[\d.]+) )*\/([\w.-]+) Do(?: Q)*$/.exec(drawing)
  if (!draw) return
  const image = objects.lookup(key(draw[1]!))
  if (!(image instanceof PDFRawStream) || image.dict.lookup(key('Subtype')) !== key('Image')
    || image.dict.lookup(key('ColorSpace')) !== key('DeviceRGB') || image.dict.lookup(key('Filter')) !== key('FlateDecode')
    || image.dict.lookup(key('BitsPerComponent'), PDFNumber).asNumber() !== 8 || image.dict.has(key('DecodeParms'))) return
  const width = image.dict.lookup(key('Width'), PDFNumber).asNumber()
  const height = image.dict.lookup(key('Height'), PDFNumber).asNumber()
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 120 || width > 1200
    || height <= 0 || Math.abs(width / height - 2.68) > 0.12) return
  const size = width * height * 3
  const rgb = decodePDFRawStream(image).getBytes(size + 1)
  if (rgb.length !== size) return

  function coverage(x1: number, y1: number, x2: number, y2: number, turquoise = false) {
    let count = 0, hits = 0
    for (let y = Math.round(height * y1); y < Math.round(height * y2); y++) {
      for (let x = Math.round(width * x1); x < Math.round(width * x2); x++) {
        const i = (y * width + x) * 3
        const r = rgb[i]!, g = rgb[i + 1]!, b = rgb[i + 2]!
        if (turquoise ? g - r > 75 && b - r > 60 && g > 120 && b > 110 : Math.max(r, g, b) < 150) hits++
        count++
      }
    }
    return hits / count
  }
  const qr = coverage(0.07, 0.18, 0.3, 0.82)
  const brand = coverage(0.5, 0.25, 0.92, 0.5)
  if (qr < 0.3 || qr > 0.72 || brand < 0.2 || brand > 0.6
    || coverage(0.37, 0.23, 0.48, 0.46) < 0.48 || coverage(0.37, 0.47, 0.48, 0.54, true) < 0.3) return
  return { rgb, width, height }
}

export async function badgePreview(badge: NonNullable<ReturnType<typeof readBadge>>) {
  if (typeof OffscreenCanvas === 'undefined') return
  const { rgb, width, height } = badge
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const pixels = ctx.createImageData(width, height)
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    pixels.data[j] = rgb[i]!
    pixels.data[j + 1] = rgb[i + 1]!
    pixels.data[j + 2] = rgb[i + 2]!
    pixels.data[j + 3] = 255
  }
  ctx.putImageData(pixels, 0, 0)
  return canvas.convertToBlob()
}

// 仅接受单张扫描图后追加的、完整独立的分页水印绘制指令。
export function findCornerLayer(source: string, objects: PDFDict, page: Rectangle) {
  const marker = source.indexOf('/Artifact')
  if (marker < 0) return
  const body = source.slice(0, marker).trimEnd()
  const scan = /^q (?:[\d.]+ [JjwGg] )*q [\d.]+ 0 0 [\d.]+ [\d.]+ [\d.]+ cm \/([\w.-]+) Do Q Q$/.exec(body)
  if (!scan) return
  const main = objects.lookup(key(scan[1]!))
  if (!(main instanceof PDFRawStream) || main.dict.lookup(key('Subtype')) !== key('Image')) return
  const mark = /^\/Artifact <<\s*\/Subtype \/Watermark \/Type \/Pagination\s*>>\s*BDC q 1(?:\.0+)? 0(?:\.0+)? 0(?:\.0+)? 1(?:\.0+)? ([\d.]+) ([\d.]+) cm \/[\w.-]+ gs \/([\w.-]+) Do Q EMC$/.exec(source.slice(marker))
  if (!mark) return
  const form = objects.lookup(key(mark[3]!))
  if (!(form instanceof PDFRawStream) || form.dict.lookup(key('Subtype')) !== key('Form')) return
  const matrix = form.dict.lookup(key('Matrix'))
  if (matrix && (!(matrix instanceof PDFArray) || matrix.size() !== 6
    || [1, 0, 0, 1, 0, 0].some((v, i) => matrix.lookup(i, PDFNumber).asNumber() !== v))) return
  const box = form.dict.lookup(key('BBox'), PDFArray).asRectangle()
  const x = Number(mark[1]) + box.x, y = Number(mark[2]) + box.y
  if (!Number.isFinite(x + y) || x < page.width * 0.7 || y < 0 || x + box.width > page.width
    || y + box.height > page.height * 0.13 || box.height <= 0 || Math.abs(box.width / box.height - 2.7) > 0.15) return
  const badge = readBadge(form)
  if (!badge) return
  return { body, form, badge, rect: { ...box, x, y } }
}
