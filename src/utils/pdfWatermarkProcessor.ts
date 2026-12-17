import {
  EncryptedPDFError, JpegEmbedder, PDFArray, PDFDict, PDFDocument,
  PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, rgb,
  type PDFObject, type PDFPage,
} from 'pdf-lib'
import { cleanScanFooter } from './scanFooter.ts'
import { badgePreview, findCornerLayer, readDrawing } from './pdfLayerWatermark.ts'
import {
  containsRect, selectionToPdf, validateSelections, validateWatermarkFile, watermarkLimits,
  type Rectangle, type WatermarkPage, type WatermarkRequest, type WatermarkResult,
} from './pdfWatermark.ts'

const key = PDFName.of
const skip = (reason: string): WatermarkPage => ({ kind: 'skipped', reason })
const unmatched = '未匹配所选水印，或页面结构不支持。'

interface Draw { width: number; height: number; x: number; y: number; name: PDFName; command: string }

// 严格匹配扫描件的独立绘图指令。不对包含文本、裁剪、嵌套变换等内容的任意 PDF 做字符串替换。
function readPageSource(page: PDFPage) {
  let stream = page.node.Contents()
  if (stream instanceof PDFArray && stream.size() === 1) stream = stream.lookup(0, PDFStream)
  return readDrawing(stream)
}

function readDraws(source: string) {
  let commands = source.replace(/^q Q /, '')
  if (/^q (?:\/Perceptual ri )?q /.test(commands) && commands.endsWith(' Q')) {
    commands = commands.slice(2, -2).replace(/^\/Perceptual ri /, '')
  }
  const draws: Draw[] = []
  for (const command of commands.split(/(?<= Q) (?=q )/)) {
    const match = /^q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm \/([\w.-]+) Do Q$/.exec(command)
    if (!match || draws.length === 2) return
    const [width, height, x, y] = match.slice(1, 5).map(Number) as [number, number, number, number]
    if (![width, height, x, y].every(Number.isFinite) || width <= 0 || height <= 0) return
    draws.push({ width, height, x, y, name: key(match[5]!), command })
  }
  return draws
}

function findWatermarkLink(annotations: PDFArray, draw: Draw) {
  for (let i = 0; i < annotations.size(); i++) {
    const annotation = annotations.lookup(i)
    if (!(annotation instanceof PDFDict) || annotation.lookup(key('Subtype')) !== key('Link')) continue
    const rect = annotation.lookup(key('Rect')), action = annotation.lookup(key('A'))
    if (!(rect instanceof PDFArray) || rect.size() !== 4 || !(action instanceof PDFDict) || action.lookup(key('S')) !== key('URI')) continue
    const uri = action.lookup(key('URI'))
    if (!(uri instanceof PDFString || uri instanceof PDFHexString)
      || !/^https?:\/\/(?:[\w-]+\.)*camscanner\.com\/user\/download(?:[/?#]|$)/i.test(uri.decodeText())) continue
    const box = rect.asRectangle()
    if (Math.abs(box.x - draw.x) <= 1 && Math.abs(box.y - draw.y) <= 1
      && Math.abs(box.width - draw.width) <= 1 && Math.abs(box.height - draw.height) <= 1) return i
  }
  return -1
}

type FooterCache = Map<PDFRawStream, { ref: PDFRef; preview: Blob }>

async function processPage(page: PDFPage, mode: WatermarkRequest['mode'], cache: FooterCache, areas?: Rectangle[]): Promise<WatermarkPage> {
  const { x, y, width, height } = page.getCropBox()
  if (x !== 0 || y !== 0 || page.getRotation().angle !== 0) return skip(unmatched)
  const source = readPageSource(page)
  const resources = page.node.Resources()?.clone()
  const objects = resources?.lookup(key('XObject'))
  if (!source || !resources || !(objects instanceof PDFDict)) return skip(unmatched)
  const context = page.doc.context
  const layer = mode !== 'footer' && findCornerLayer(source, objects, page.getCropBox())
  if (layer) {
    if (areas && !areas.some(area => containsRect(area, layer.rect))) return skip(unmatched)
    const preview = areas ? undefined : await badgePreview(layer.badge)
    // 同一 Form 可以在共享资源表中有多个名称。只在本页的副本上去掉全部别名。
    const local = objects.clone()
    for (const name of objects.keys()) if (objects.lookup(name) === layer.form) local.delete(name)
    resources.set(key('XObject'), local)
    page.node.set(key('Resources'), resources)
    page.node.set(key('Contents'), context.register(context.flateStream(layer.body)))
    return { kind: 'layer', preview }
  }
  const [main, corner] = readDraws(source) ?? []
  if (!main || (corner ? mode === 'footer' : mode === 'corner')) return skip(unmatched)
  const image = objects.lookup(main.name)
  if (!(image instanceof PDFRawStream) || image.dict.lookup(key('Subtype')) !== key('Image')) return skip(unmatched)

  // 资源和批注可能被多页共享。仅替换当前页的引用。
  const images = objects.clone()
  resources.set(key('XObject'), images)
  let result: WatermarkPage
  if (corner) {
    if (areas && !areas.some(area => containsRect(area, corner))) return skip(unmatched)
    const annotations = page.node.Annots()?.clone()
    const mark = images.lookup(corner.name)
    if (!annotations || !(mark instanceof PDFRawStream) || mark === image
      || mark.dict.lookup(key('Subtype')) !== key('Image') || mark.dict.lookup(key('Filter')) !== key('DCTDecode')
      || corner.x < width * 0.7 || corner.x + corner.width > width || corner.y + corner.height > height * 0.13
      || main.y < corner.y + corner.height || main.width < width * 0.5 || main.height < height * 0.5
      || Math.abs(corner.width / corner.height - 104 / 30) > 0.1 || mark.getContentsSize() > 512 * 1024) return skip(unmatched)
    const index = findWatermarkLink(annotations, corner)
    if (index < 0) return skip('右下角图片与扫描全能王链接不匹配。')
    const jpeg = mark.getContents().slice()
    const info = await JpegEmbedder.for(jpeg)
    if (info.width > 1600 || Math.abs(info.width / info.height - corner.width / corner.height) > 0.1) return skip(unmatched)
    annotations.remove(index)
    images.delete(corner.name)
    page.node.set(key('Contents'), context.register(context.flateStream(source.replace(corner.command, ''))))
    if (annotations.size()) page.node.set(key('Annots'), annotations)
    else page.node.delete(key('Annots'))
    result = { kind: 'corner', preview: new Blob([jpeg], { type: 'image/jpeg' }) }
  } else {
    const dict = image.dict
    if (main.x || main.y || main.width !== width || main.height !== height
      || dict.lookup(key('Filter')) !== key('DCTDecode') || dict.lookup(key('ColorSpace')) !== key('DeviceRGB')
      || ['Mask', 'SMask', 'Decode', 'DecodeParms'].some(name => dict.has(key(name)))) return skip(unmatched)
    // 同一原图被多页引用时，输出也只嵌入一份清理后的 JPEG。
    let replacement = cache.get(image)
    if (!replacement) {
      const jpeg = image.getContents().slice()
      const info = await JpegEmbedder.for(jpeg)
      if (info.width !== dict.lookup(key('Width'), PDFNumber).asNumber()
        || info.height !== dict.lookup(key('Height'), PDFNumber).asNumber()) return skip(unmatched)
      if (info.width * info.height > watermarkLimits.pixels || Math.max(info.width, info.height) > watermarkLimits.side) {
        return skip('扫描图尺寸超限，已保留原图以免降低清晰度。')
      }
      const clean = await cleanScanFooter(jpeg, info.width, info.height)
      if (!clean) return skip('未识别到白底横幅，或无法在保持原画质的前提下清除。')
      replacement = { ref: context.register(PDFRawStream.of(dict.clone(), clean.bytes)), preview: clean.preview }
      cache.set(image, replacement)
    }
    images.set(main.name, replacement.ref)
    result = { kind: 'footer', preview: replacement.preview }
  }
  page.node.set(key('Resources'), resources)
  return result
}

async function processManualPage(page: PDFPage, pageNumber: number, request: Extract<WatermarkRequest, { mode: 'manual' }>, cache: FooterCache): Promise<WatermarkPage> {
  const areas = request.selections
    .filter(selection => request.allPages || selection.page === pageNumber)
    .map(selection => selectionToPdf(selection, page.getMediaBox(), page.getCropBox(), page.getRotation().angle))
  if (!areas.length) return skip('本页没有选框。')

  // 完全落入选框的已知水印图层和专属链接可以直接移除。其他内容只做视觉遮盖。
  const known = await processPage(page, 'corner', cache, areas).catch(() => undefined)
  // pdf-lib 会向 Contents 数组追加绘制操作，不能修改其他页共用的数组。
  const contents = page.node.Contents()
  if (contents instanceof PDFArray) page.node.set(key('Contents'), contents.clone())
  for (const area of areas) page.drawRectangle({ ...area, color: rgb(1, 1, 1), borderWidth: 0 })
  return { kind: 'manual', count: areas.length, removedLayer: known?.kind === 'layer' || known?.kind === 'corner' }
}

// pdf-lib 保存时也会写入失去引用的对象。只保留从文档入口仍能访问的对象，避免旧图和链接残留。
function pruneUnusedObjects(doc: PDFDocument) {
  const stack: (PDFObject | undefined)[] = Object.values(doc.context.trailerInfo)
  const used = new Set<PDFRef>()
  while (stack.length) {
    const object = stack.pop()
    if (object instanceof PDFRef) {
      if (used.has(object)) continue
      used.add(object)
      stack.push(doc.context.lookup(object))
    } else if (object instanceof PDFDict) {
      for (const value of object.values()) stack.push(value)
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) stack.push(object.get(i))
    } else if (object instanceof PDFStream) stack.push(object.dict)
  }
  for (const [ref] of doc.context.enumerateIndirectObjects()) {
    if (!used.has(ref)) doc.context.delete(ref)
  }
}

export async function removePdfWatermarks(request: WatermarkRequest): Promise<WatermarkResult> {
  const { file, mode } = request
  validateWatermarkFile(file)
  if (!['auto', 'footer', 'corner', 'manual'].includes(mode)) throw new Error('请选择有效的识别范围。')
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, throwOnInvalidObject: true })
  } catch (error) {
    if (error instanceof EncryptedPDFError) throw new Error('无法处理加密 PDF，请选择未加密的副本。')
    throw new Error('无法读取 PDF，请确认文件完整，或从扫描全能王重新导出。')
  }
  if (!doc.getPageCount() || doc.getPageCount() > watermarkLimits.pages) {
    throw new Error(`仅支持 1～${watermarkLimits.pages} 页的 PDF，请检查页数或拆分文件。`)
  }
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && (object.has(key('ByteRange')) || object.get(key('Type')) === key('Sig'))) {
      throw new Error('修改会使数字签名失效，请选择未签名的原件。')
    }
  }
  const pages: WatermarkPage[] = []
  const cache: FooterCache = new Map()
  if (mode === 'manual') {
    if (typeof request.allPages !== 'boolean') throw new Error('请选择有效的应用范围。')
    validateSelections(request.selections, doc.getPageCount())
  }
  for (const [i, page] of doc.getPages().entries()) {
    if (mode === 'manual') {
      pages.push(await processManualPage(page, i + 1, request, cache))
      continue
    }
    try { pages.push(await processPage(page, mode, cache)) }
    catch { pages.push(skip('无法解析本页图片，请使用新版浏览器或重新导出原始扫描件。')) }
  }
  if (pages.every(page => page.kind === 'skipped')) return { pages, bytes: null }
  pruneUnusedObjects(doc)
  const bytes = await doc.save({ updateFieldAppearances: false })
  return { pages, bytes: bytes.buffer as ArrayBuffer }
}
