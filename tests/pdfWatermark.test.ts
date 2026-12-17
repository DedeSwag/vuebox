import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { useWorkerTask } from '../src/composables/useWorkerTask.ts'
import { blankJpegFooter } from '../src/utils/jpegFooter.ts'
import { findScanFooter, verifyCleanFooter } from '../src/utils/scanFooter.ts'
import { removePdfWatermarks } from '../src/utils/pdfWatermarkProcessor.ts'
import {
  selectionToPdf, validateSelections, validateWatermarkFile, type WatermarkRequest, type WatermarkResult,
} from '../src/utils/pdfWatermark.ts'

// 构造 4:2:0 基线 JPEG。仅使用 DC 差值 0、±127，首块为灰色，白底上可指定一个灰色块。
function jpeg(width: number, height: number, gray = -1) {
  const bytes = [
    255, 216, 255, 219, 0, 67, 0, ...Array(64).fill(8),
    255, 192, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 34, 0, 2, 17, 0, 3, 17, 0,
    255, 196, 0, 39, 0, 1, 1, ...Array(14).fill(0), 0, 7, 16, 1, ...Array(15).fill(0), 0,
    255, 218, 0, 12, 3, 1, 0, 2, 0, 3, 0, 0, 63, 0,
  ]
  let bits = '', white = false
  for (let i = 0; i < Math.ceil(width / 16) * Math.ceil(height / 16); i++) {
    const next = i > 0 && i !== gray
    bits += (next === white ? '0' : next ? '101111111' : '100000000') + '0'.repeat(11)
    white = next
  }
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
  for (let i = 0; i < bits.length; i += 8) {
    const byte = parseInt(bits.slice(i, i + 8), 2)
    bytes.push(byte)
    if (byte === 255) bytes.push(0)
  }
  return Uint8Array.from([...bytes, 255, 217])
}

test('底部 JPEG 仅替换指定行以下的压缩块，保留原尺寸、正文及非整字节边界', () => {
  for (const width of [64, 78, 127]) {
    const original = jpeg(width, 95, Math.ceil(width / 16) * 5 - 1)
    const input = original.slice()
    assert.deepEqual(blankJpegFooter(input, width, 95, 48), jpeg(width, 95))
    assert.deepEqual(input, original)
    assert.equal(blankJpegFooter(input, width, 95, 47), undefined)
    assert.equal(blankJpegFooter(input, width, 99, 48), undefined)
    assert.equal(blankJpegFooter(input.subarray(0, -2), width, 95, 48), undefined)
    input[input.indexOf(192)] = 194
    assert.equal(blankJpegFooter(input, width, 95, 48), undefined)
  }
  assert.equal(blankJpegFooter(jpeg(64, 95, 13), 64, 95, 48), undefined)
})

function blankStrip(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  function fill(x: number, y: number, w: number, h: number, color = [14, 25, 49, 255]) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.set(color, (row * width + col) * 4)
    }
  }
  return { width, height, data, fill }
}

test('底部横幅需同时满足彩色标志、文字分布、分隔线、留白和框外像素校验', () => {
  const original = blankStrip(1000, 120)
  const { fill } = original
  const clean = blankStrip(1000, 120)
  assert.equal(findScanFooter(original), undefined)
  fill(250, 45, 45, 45)
  fill(258, 55, 29, 12, [255, 255, 255, 255])
  fill(302, 53, 164, 16)
  fill(497, 51, 2, 31)
  fill(519, 57, 91, 10)
  fill(651, 57, 99, 10)
  assert.equal(findScanFooter(original), undefined)
  fill(250, 82, 45, 8, [0, 197, 163, 255])
  const box = findScanFooter(original)
  assert.deepEqual(box, { x: 244, y: 39, width: 512, height: 57 })
  assert.equal(verifyCleanFooter(original, clean, box!), true)
  assert.equal(verifyCleanFooter(original, original, box!), false)
  fill(920, 65, 1, 1, [254, 255, 255, 255])
  assert.equal(verifyCleanFooter(original, clean, box!), false)
  fill(400, 41, 20, 1, [201, 201, 201, 255])
  assert.equal(findScanFooter(original), undefined)
  fill(290, 23, 70, 8)
  assert.equal(findScanFooter(original), undefined)
})

test('横幅在不同页宽下保持居中时可识别，偏移或底部间距异常仍跳过', () => {
  // 用合成色块模拟 1015 × 90 的横幅，改变纸张宽度而不拉伸标志。
  function strip(width: number, left: number, gap = 60) {
    const image = blankStrip(width, 300)
    const top = image.height - gap - 90
    image.fill(left, top, 90, 72)
    image.fill(left + 16, top + 20, 58, 24, [255, 255, 255, 255])
    image.fill(left, top + 72, 90, 18, [0, 197, 163, 255])
    image.fill(left + 107, top + 16, 330, 32)
    image.fill(left + 501, top + 12, 4, 62)
    image.fill(left + 545, top + 24, 185, 20)
    image.fill(left + 813, top + 24, 202, 20)
    return image
  }
  assert.deepEqual(findScanFooter(strip(2180, 593)), { x: 579, y: 136, width: 1043, height: 118 })
  assert.ok(findScanFooter(strip(2500, 755)))
  assert.equal(findScanFooter(strip(2180, 525)), undefined)
  assert.equal(findScanFooter(strip(2180, 593, 15)), undefined)
})

const key = PDFName.of
const url = 'https://v3.camscanner.com/user/download'
const body = jpeg(128, 96)
const logo = jpeg(104, 30)
const asFile = async (doc: PDFDocument) => new File([await doc.save()], '扫描件.pdf')

async function fixture(target = url, left = 723, extra = '') {
  const doc = await PDFDocument.create()
  const page = doc.addPage([842, 595])
  const ctx = doc.context
  const scan = await doc.embedJpg(body)
  const mark = await doc.embedJpg(logo)
  const resources = ctx.register(ctx.obj({ XObject: { Scan: scan.ref, Badge: mark.ref } }))
  const command = 'q Q q /Perceptual ri q 742.66 0 0 543 49.67 52 cm /Scan Do Q q 104 0 0 30 723 10\ncm /Badge Do Q Q'
  const contents = ctx.register(ctx.flateStream(command + extra))
  const link = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [left, 10, left + 104, 40],
    A: { S: 'URI', URI: PDFString.of(target) },
  }))
  page.node.set(key('Resources'), resources)
  page.node.set(key('Contents'), contents)
  page.node.set(key('Annots'), ctx.obj([{ Subtype: 'Text', Rect: [20, 50, 40, 60] }, link]))
  return { doc, resources, contents }
}

test('右下角移除专属图片、绘图命令及链接，保留正文 JPEG 原始字节、页面和其他批注', async () => {
  const { doc } = await fixture()
  const file = await asFile(doc)
  const { pages, bytes } = await removePdfWatermarks({ file, mode: 'auto' })
  assert.equal(pages[0]?.kind, 'corner')
  assert.ok(bytes)
  const output = await PDFDocument.load(bytes)
  const page = output.getPage(0)
  assert.deepEqual(page.getSize(), { width: 842, height: 595 })
  const objects = page.node.Resources()!.lookup(key('XObject'), PDFDict)
  assert.equal(objects.has(key('Badge')), false)
  assert.deepEqual(objects.lookup(key('Scan'), PDFRawStream).getContents(), body)
  const stream = page.node.lookup(key('Contents'), PDFRawStream)
  assert.equal(Buffer.from(decodePDFRawStream(stream).decode()).toString().trim(), 'q Q q /Perceptual ri q 742.66 0 0 543 49.67 52 cm /Scan Do Q  Q')
  assert.equal(page.node.Annots()!.size(), 1)
  assert.equal(page.node.Annots()!.lookup(0, PDFDict).get(key('Subtype')), key('Text'))
  assert.ok(!Buffer.from(bytes).includes(logo))
  assert.equal(output.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFDict && o.has(key('A'))), false)
})

test('共享资源的混合 PDF 只改命中页，无链接页和空白页均保留', async () => {
  const { doc, resources, contents } = await fixture()
  const other = doc.addPage([842, 595])
  other.node.set(key('Resources'), resources)
  other.node.set(key('Contents'), contents)
  doc.addPage([400, 500])
  const { bytes, pages } = await removePdfWatermarks({ file: await asFile(doc), mode: 'corner' })
  assert.deepEqual(pages.map(p => p.kind), ['corner', 'skipped', 'skipped'])
  const output = await PDFDocument.load(bytes!)
  assert.equal(output.getPageCount(), 3)
  const objects = output.getPage(1).node.Resources()!.lookup(key('XObject'), PDFDict)
  assert.deepEqual(objects.lookup(key('Badge'), PDFRawStream).getContents(), logo)
  assert.deepEqual(output.getPage(2).getSize(), { width: 400, height: 500 })
})

test('链接域名、位置、识别范围不符及复杂绘图均不生成副本', async () => {
  for (const { doc } of [
    await fixture('https://camscanner.com.example.org/user/download'), await fixture(url, 695),
    await fixture(url, 723, ' BT (footer) Tj ET'),
  ]) {
    const result = await removePdfWatermarks({ file: await asFile(doc), mode: 'auto' })
    assert.equal(result.pages[0]?.kind, 'skipped')
    assert.equal(result.bytes, null)
  }
  const { doc } = await fixture()
  assert.equal((await removePdfWatermarks({ file: await asFile(doc), mode: 'footer' })).bytes, null)
})

// 分页水印没有链接，多个页面通过不同别名引用同一份 Form。
async function layerFixture(colored = true, extra = '') {
  const doc = await PDFDocument.create()
  const ctx = doc.context
  const scan = await doc.embedJpg(body)
  const data = new Uint8Array(241 * 90 * 3).fill(255)
  for (let y = 16; y < 74; y++) {
    for (let x = 17; x < 222; x++) {
      const qr = x < 73 && (x + y) % 2
      const icon = x >= 89 && x < 116
      const word = x >= 121 && x % 2 && y >= 22 && y < 45
      const offset = (241 * y + x) * 3
      if (qr || word || (icon && y >= 20 && y < 41)) data.set([14, 25, 49], offset)
      if (colored && icon && y >= 42 && y < 48) data.set([0, 197, 162], offset)
    }
  }
  const badge = ctx.register(ctx.flateStream(data, {
    Type: 'XObject', Subtype: 'Image', Width: 241, Height: 90, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }))
  const form = ctx.register(ctx.flateStream('q 60.75 0 0 22.5 0 0 cm /Badge Do Q' + extra, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60.75, 22.5], Resources: { XObject: { Badge: badge } },
  }))
  const resources = ctx.register(ctx.obj({ XObject: { Fm0: form, Fm1: form, Scan: scan.ref }, ExtGState: { GS0: { ca: 1 } } }))
  for (const n of [0, 1]) {
    const page = doc.addPage([595.28, 841.89])
    page.node.set(key('Resources'), resources)
    const stream = 'q 0 J 0 j 0.57 w 0.000 G 0.000 g q 511.95 0 0 785.19 41.6 28.3 cm /Scan Do Q Q\n'
      + '/Artifact <</Subtype /Watermark /Type /Pagination >>BDC\n'
      + `q 1.00000 0.00000 0.00000 1.00000 527.03000 7.50000 cm /GS0 gs /Fm${n} Do Q EMC`
    page.node.set(key('Contents'), ctx.register(ctx.flateStream(stream)))
  }
  return asFile(doc)
}

test('无链接的右下角分页水印移除所有别名，保留扫描图，跳过相似标志和带额外内容的图层', async () => {
  const file = await layerFixture()
  const { pages, bytes } = await removePdfWatermarks({ file, mode: 'auto' })
  assert.deepEqual(pages.map(p => p.kind), ['layer', 'layer'])
  const out = await PDFDocument.load(bytes!)
  for (const page of out.getPages()) {
    const objects = page.node.Resources()!.lookup(key('XObject'), PDFDict)
    assert.deepEqual(objects.keys(), [key('Scan')])
    assert.deepEqual(objects.lookup(key('Scan'), PDFRawStream).getContents(), body)
    const stream = page.node.lookup(key('Contents'), PDFRawStream)
    assert.doesNotMatch(Buffer.from(decodePDFRawStream(stream).decode()).toString(), /Artifact/)
  }
  assert.equal((await removePdfWatermarks({ file, mode: 'footer' })).bytes, null)
  for (const other of [await layerFixture(false), await layerFixture(true, ' BT (text) Tj ET')]) {
    assert.equal((await removePdfWatermarks({ file: other, mode: 'auto' })).bytes, null)
  }
})

test('手动框选仅修改指定页，应用到所有页面时复用相对位置，保留共用的扫描图', async () => {
  const file = await layerFixture()
  const selections = [{ page: 1, x: 0.88, y: 0.963, width: 0.12, height: 0.037 }]
  for (const allPages of [false, true]) {
    const { pages, bytes } = await removePdfWatermarks({ file, mode: 'manual', selections, allPages })
    const out = await PDFDocument.load(bytes!)
    for (const [i, page] of out.getPages().entries()) {
      const objects = page.node.Resources()!.lookup(key('XObject'), PDFDict)
      assert.deepEqual(objects.lookup(key('Scan'), PDFRawStream).getContents(), body)
      if (!allPages && i === 1) {
        assert.equal(pages[i]?.kind, 'skipped')
        assert.ok(objects.has(key('Fm1')))
        assert.ok(page.node.Contents() instanceof PDFRawStream)
      } else {
        assert.deepEqual(pages[i], { kind: 'manual', count: 1, removedLayer: true })
        assert.deepEqual(objects.keys(), [key('Scan')])
        const contents = page.node.lookup(key('Contents'), PDFArray)
        const mask = contents.lookup(contents.size() - 1, PDFRawStream)
        assert.match(Buffer.from(decodePDFRawStream(mask).decode()).toString(), /1 1 1 rg/)
      }
    }
  }
})

test('未匹配或只框住部分水印时只叠加选框，共用的原内容和批注不变', async () => {
  const { doc, contents, resources } = await fixture()
  const shared = doc.context.register(doc.context.obj([contents]))
  doc.getPage(0).node.set(key('Contents'), shared)
  const other = doc.addPage([842, 595])
  other.node.set(key('Resources'), resources)
  other.node.set(key('Contents'), shared)
  const selections = [
    { page: 1, x: 0.9, y: 0.95, width: 0.1, height: 0.05 },
    { page: 1, x: 0.4, y: 0.9, width: 0.2, height: 0.1 },
  ]
  const { pages, bytes } = await removePdfWatermarks({ file: await asFile(doc), mode: 'manual', selections, allPages: false })
  assert.deepEqual(pages[0], { kind: 'manual', count: 2, removedLayer: false })
  const out = await PDFDocument.load(bytes!)
  assert.equal(out.getPage(1).node.lookup(key('Contents'), PDFArray).size(), 1)
  assert.equal(out.getPage(0).node.Annots()!.size(), 2)
  const objects = out.getPage(0).node.Resources()!.lookup(key('XObject'), PDFDict)
  assert.deepEqual(objects.lookup(key('Badge'), PDFRawStream).getContents(), logo)
  assert.deepEqual(objects.lookup(key('Scan'), PDFRawStream).getContents(), body)
})

test('选框按可见裁剪区和页面旋转映射，拒绝越界、空框和无效页码', () => {
  const media = { x: 10, y: 20, width: 500, height: 800 }
  const crop = { x: 110, y: 0, width: 440, height: 820 }
  const area = { page: 1, x: 0.125, y: 0.25, width: 0.25, height: 0.5 }
  assert.deepEqual(selectionToPdf(area, media, crop, 0), { x: 160, y: 220, width: 100, height: 400 })
  assert.deepEqual(selectionToPdf(area, media, crop, 90), { x: 210, y: 120, width: 200, height: 200 })
  assert.deepEqual(selectionToPdf(area, media, crop, 180), { x: 360, y: 220, width: 100, height: 400 })
  assert.deepEqual(selectionToPdf(area, media, crop, -90), { x: 210, y: 520, width: 200, height: 200 })
  assert.throws(() => selectionToPdf(area, media, crop, 45), /旋转/)
  assert.throws(() => validateSelections([], 1), /框选/)
  assert.throws(() => validateSelections(Array(31).fill(area), 1), /框选/)
  for (const bad of [{ page: 2 }, { page: 0 }, { x: NaN }, { y: -0.1 }, { width: 1 }, { height: 0 }]) {
    assert.throws(() => validateSelections([{ ...area, ...bad }], 1), /超出/)
  }
})

test('空文件、格式、文件大小、损坏、数字签名和页数限制', async () => {
  assert.throws(() => validateWatermarkFile({ name: 'a.txt', size: 20 }), /PDF/)
  assert.throws(() => validateWatermarkFile({ name: 'a.pdf', size: 0 }), /为空/)
  assert.throws(() => validateWatermarkFile({ name: 'a.PDF', size: 40 * 1024 * 1024 + 1 }), /40 MiB/)
  await assert.rejects(removePdfWatermarks({ file: new File(['test'], 'a.pdf'), mode: 'auto' }), /无法读取/)
  const { doc } = await fixture()
  doc.context.register(doc.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] }))
  await assert.rejects(removePdfWatermarks({ file: await asFile(doc), mode: 'auto' }), /数字签名/)
  for (let i = 0; i < 100; i++) doc.addPage()
  await assert.rejects(removePdfWatermarks({ file: await asFile(doc), mode: 'auto' }), /100 页/)
})

test('取消或更换输入后终止 Worker，已过期的 PDF 不能恢复下载', async () => {
  let task!: ReturnType<typeof useWorkerTask<WatermarkRequest, WatermarkResult>>
  let stops = 0
  const worker = { postMessage() {}, terminate() { stops++ } } as Worker
  const app = createSSRApp({
    setup() {
      task = useWorkerTask<WatermarkRequest, WatermarkResult>(() => worker)
      return () => null
    },
  })
  await renderToString(app)
  const file = new File(['test'], 'a.pdf')
  task.run({ file, mode: 'auto' })
  const late = worker.onmessage!
  task.run({ file, mode: 'corner' })
  assert.equal(stops, 1)
  const event = new MessageEvent('message', { data: { result: { pages: [], bytes: new ArrayBuffer(8) } } })
  late.call(worker, event)
  assert.equal(task.busy.value, true)
  assert.equal(task.result.value, null)
  task.reset()
  worker.onmessage!.call(worker, event)
  assert.equal(stops, 2)
  assert.equal(task.result.value, null)
  assert.equal(task.busy.value, false)
})
