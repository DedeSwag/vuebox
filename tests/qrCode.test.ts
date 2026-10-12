import test from 'node:test'
import assert from 'node:assert/strict'
import jsQR from 'jsqr'
import { encodeQr } from '../src/utils/qrEncoder.ts'
import { maxLogoBytes, normalizeQrColor, qrDefaults, qrGeometry, qrLogoLayout, qrPixels, validateQrLogo, type QrLevel } from '../src/utils/qrCode.ts'

test('二维码：文本、网址、纯数字、零、Unicode 和空白原文均可扫码还原', () => {
  for (const text of ['你好，VueBox 😀', 'https://example.com/path?a=1&b=%20#hello', '001234567890', '0', '  第一行\n第二行\r\n ', '<script>alert(1)</script>']) {
    for (const level of ['L', 'M', 'Q', 'H'] as const) {
      const matrix = encodeQr({ text, level })
      const pixels = qrPixels(matrix, 256, qrDefaults.foreground, qrDefaults.background)
      assert.equal(jsQR(pixels, 256, 256)?.data, text, `${level}: ${text}`)
    }
  }
})

test('二维码：128～512 精确尺寸、完整静区、自定义颜色与默认回退', () => {
  const matrix = encodeQr({ text: 'VueBox QR', level: 'M' })
  for (const size of [128, 129, 255, 256, 512]) {
    const pixels = qrPixels(matrix, size, '#123', '#fff')
    assert.equal(pixels.length, size * size * 4)
    assert.equal(jsQR(pixels, size, size)?.data, 'VueBox QR')
    const { offset, scale } = qrGeometry(matrix.size, size)
    assert.ok(offset >= scale * 4)
    assert.deepEqual([...pixels.slice(0, 4)], [255, 255, 255, 255])
    const corner = (offset * size + offset) * 4
    assert.deepEqual([...pixels.slice(corner, corner + 4)], [17, 34, 51, 255])
  }
  assert.equal(normalizeQrColor(' #aBc ', qrDefaults.foreground), '#AABBCC')
  assert.equal(normalizeQrColor('123456', qrDefaults.foreground), '#123456')
  for (const invalid of ['', '#12', '#abcd', '#12345678', 'red', '#gggggg', 'url(test)']) {
    assert.equal(normalizeQrColor(invalid, qrDefaults.foreground), '#000000')
    assert.equal(normalizeQrColor(invalid, qrDefaults.background), '#FFFFFF')
  }
})

test('二维码：拒绝过长内容和错误参数，容量取决于编码与纠错等级', () => {
  assert.throws(() => encodeQr({ text: '', level: 'M' }), /请输入/)
  assert.throws(() => encodeQr({ text: '1'.repeat(7090), level: 'L' }), /内容过长/)
  assert.throws(() => encodeQr({ text: '中'.repeat(1000), level: 'L' }), /内容过长/)
  const text = 'x'.repeat(1500)
  assert.ok(encodeQr({ text, level: 'L' }).size)
  assert.throws(() => encodeQr({ text, level: 'H' }), /内容过长/)
  assert.throws(() => encodeQr({ text: 'hi', level: 'X' as QrLevel }), /纠错等级/)
  for (const size of [127, 513, NaN, 256.5]) assert.throws(() => qrGeometry(21, size), /尺寸/)
  const largest = encodeQr({ text: '1'.repeat(7089), level: 'L' })
  assert.equal(largest.size, 177)
  assert.throws(() => qrPixels(largest, 128, '#000', '#fff'), /至少 185 px/)
})

test('二维码 Logo：保持长宽比与居中，H 级可还原带默认中心遮挡的示例', () => {
  const text = 'https://example.com/vuebox'
  const matrix = encodeQr({ text, level: 'H' })
  const placement = qrLogoLayout(matrix.size, 256, 18, 400, 200)
  assert.equal(placement.width / placement.height, 2)
  assert.equal(placement.left * 2 + placement.box, 256)
  const pixels = qrPixels(matrix, 256, '#000', '#fff')
  for (let y = Math.floor(placement.left); y < Math.ceil(placement.left + placement.box); y++) {
    for (let x = Math.floor(placement.left); x < Math.ceil(placement.left + placement.box); x++) {
      pixels.set([255, 255, 255, 255], (y * 256 + x) * 4)
    }
  }
  assert.equal(jsQR(pixels, 256, 256)?.data, text)
  for (const percent of [0, 26, NaN]) assert.throws(() => qrLogoLayout(21, 256, percent, 10, 10), /Logo 大小/)
  assert.throws(() => qrLogoLayout(21, 256, 18, 0, 10), /尺寸/)
})

test('二维码 Logo：读取前限制文件体积及图片类型', () => {
  const file = { name: 'logo.png', type: 'image/png', size: 1024 }
  assert.doesNotThrow(() => validateQrLogo(file))
  assert.doesNotThrow(() => validateQrLogo({ ...file, type: '', name: 'LOGO.JPG' }))
  assert.throws(() => validateQrLogo({ ...file, size: 0 }), /为空/)
  assert.throws(() => validateQrLogo({ ...file, size: maxLogoBytes + 1 }), /5 MiB/)
  assert.throws(() => validateQrLogo({ ...file, type: 'text/html' }), /位图/)
})
