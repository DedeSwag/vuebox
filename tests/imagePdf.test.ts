import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { imagePdfLimits, movePdfImage, pdfPage, pdfImagePlacement, validatePdfImage, validatePdfDimensions, type ImagePdfOptions } from '../src/utils/imagePdf.ts'
import { createImagePdfBuilder } from '../src/utils/imagePdfBuilder.ts'
import { loadPdfThumbnail } from '../src/utils/pdfImageLoader.ts'

const defaults: ImagePdfOptions = { pageSize: 'a4', width: 210, height: 297, orientation: 'portrait', fit: 'contain', margin: 10 }
const jpeg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDKooor6s+HP//Z', 'base64'))
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`)

test('图片 PDF：A4 / 自定义宽高、纵横方向及无效边距', () => {
  assert.deepEqual(pdfPage(defaults), { width: 210, height: 297, margin: 10 })
  assert.deepEqual(pdfPage({ ...defaults, orientation: 'landscape' }), { width: 297, height: 210, margin: 10 })
  assert.deepEqual(pdfPage({ ...defaults, pageSize: 'custom', width: 160, height: 90, margin: 0 }), { width: 90, height: 160, margin: 0 })
  for (const value of [NaN, 0, 19, 1001, Infinity]) assert.throws(() => pdfPage({ ...defaults, pageSize: 'custom', width: value }), /宽高/)
  for (const margin of [-1, NaN, 105, 500]) assert.throws(() => pdfPage({ ...defaults, margin }), /边距/)
  assert.throws(() => pdfPage({ ...defaults, fit: 'invalid' as ImagePdfOptions['fit'] }), /适配/)
})

test('图片 PDF：完整留白与铺满裁剪均保持比例并居中', () => {
  const contain = pdfImagePlacement(600, 300, defaults)
  assert.deepEqual(contain, { x: 10, y: 101, width: 190, height: 95 })
  const cover = pdfImagePlacement(600, 300, { ...defaults, fit: 'cover' })
  close(cover.width, 554)
  close(cover.height, 277)
  close(cover.x, -172)
  close(cover.y, 10)
  for (const [width, height] of [[100, 100], [100, 1000], [1000, 100]]) {
    for (const fit of ['contain', 'cover'] as const) {
      const placement = pdfImagePlacement(width!, height!, { ...defaults, fit })
      close(placement.width / placement.height, width! / height!)
      close(placement.x * 2 + placement.width, 210)
      close(placement.y * 2 + placement.height, 297)
    }
  }
})

test('图片 PDF：格式、体积、空文件与像素上限均先校验', () => {
  for (const [name, type] of [['a.JPG', 'image/jpeg'], ['a.png', 'image/png'], ['a.webp', 'image/webp'], ['a.gif', 'image/gif'], ['a.jpeg', '']]) {
    assert.doesNotThrow(() => validatePdfImage({ name: name!, type: type!, size: 10 }))
  }
  assert.throws(() => validatePdfImage({ name: 'x.svg', type: 'image/svg+xml', size: 10 }), /格式不支持/)
  assert.throws(() => validatePdfImage({ name: 'x.png', type: 'text/plain', size: 10 }), /格式不支持/)
  assert.throws(() => validatePdfImage({ name: 'x.jpg', type: '', size: 0 }), /为空/)
  assert.throws(() => validatePdfImage({ name: 'x.jpg', type: '', size: imagePdfLimits.fileBytes + 1 }), /15 MiB/)
  assert.doesNotThrow(() => validatePdfDimensions(6000, 4000))
  for (const [width, height] of [[5000, 5000], [16385, 1], [0, 1], [NaN, 20]]) assert.throws(() => validatePdfDimensions(width!, height!))
})

test('图片 PDF：重排保留每张图片且不修改原列表，边界操作无副作用', () => {
  const images = [{ id: 1 }, { id: 2 }, { id: 3 }]
  assert.deepEqual(movePdfImage(images, 0, 2).map(image => image.id), [2, 3, 1])
  assert.deepEqual(movePdfImage(images, 2, 0).map(image => image.id), [3, 1, 2])
  assert.deepEqual(images.map(image => image.id), [1, 2, 3])
  for (const [from, to] of [[-1, 0], [0, 3], [1, 1]]) assert.deepEqual(movePdfImage(images, from!, to!), images)
})

test('图片 PDF：独立解析器验证真实 PDF 页数、尺寸、图像顺序与裁剪指令', async () => {
  for (const options of [defaults, { ...defaults, fit: 'cover' as const, orientation: 'landscape' as const }, { ...defaults, pageSize: 'custom' as const, width: 100, height: 150 }]) {
    const builder = createImagePdfBuilder(options)
    assert.throws(() => builder.finish(), /至少一张/)
    builder.addImage(jpeg, 2, 1)
    builder.addImage(jpeg, 1, 2)
    const result = builder.finish()
    assert.equal(result.pages, 2)
    const parsed = await PDFDocument.load(result.bytes)
    assert.equal(parsed.getPageCount(), 2)
    for (const [index, page] of parsed.getPages().entries()) {
      const expected = pdfPage(options)
      close(page.getWidth(), expected.width * 72 / 25.4)
      close(page.getHeight(), expected.height * 72 / 25.4)
      const stream = page.node.lookup(PDFName.of('Contents'), PDFRawStream)
      const content = Buffer.from(decodePDFRawStream(stream).decode()).toString()
      assert.match(content, /re\s+W\s+n/)
      assert.match(content, new RegExp(`/I${index} Do`))
      assert.match(content, /Q\s*$/)
    }
  }
})

test('图片 PDF：取消缩略图读取会释放对象 URL，晚到的加载事件不能恢复任务', async t => {
  const previousImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  let created: { onload: (() => void) | null; onerror: (() => void) | null; src: string } | undefined
  class MockImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    src = ''
    constructor() { created = this }
  }
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: MockImage })
  t.mock.method(URL, 'createObjectURL', () => 'blob:thumbnail-test')
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {})
  try {
    const controller = new AbortController()
    const pending = loadPdfThumbnail(new File(['test'], 'test.png', { type: 'image/png' }), controller.signal)
    controller.abort()
    await assert.rejects(pending, /取消/)
    assert.equal(created?.onload, null)
    assert.equal(created?.onerror, null)
    assert.equal(created?.src, '')
    assert.equal(revoke.mock.callCount(), 1)
    assert.equal(revoke.mock.calls[0]?.arguments[0], 'blob:thumbnail-test')
  } finally {
    if (previousImage) Object.defineProperty(globalThis, 'Image', previousImage)
    else Reflect.deleteProperty(globalThis, 'Image')
  }
})
