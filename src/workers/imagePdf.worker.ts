import { createImagePdfBuilder } from '../utils/imagePdfBuilder'
import { imagePdfLimits, validatePdfImage, validatePdfDimensions, type ImagePdfRequest } from '../utils/imagePdf'

self.onmessage = async (event: MessageEvent<ImagePdfRequest>) => {
  try {
    const { files, options } = event.data
    if (!files.length || files.length > imagePdfLimits.files) throw new Error('请选择 1～50 张图片。')
    if (files.reduce((sum, file) => sum + file.size, 0) > imagePdfLimits.totalBytes) throw new Error('图片总大小不能超过 80 MiB，请分批生成。')
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') throw new Error('当前浏览器不支持本地图片处理，请使用新版 Chrome、Edge、Firefox 或 Safari。')
    const builder = createImagePdfBuilder(options)
    for (const file of files) {
      validatePdfImage(file)
      let bitmap: ImageBitmap | undefined
      try {
        bitmap = await createImageBitmap(file)
        validatePdfDimensions(bitmap.width, bitmap.height)
        const scale = Math.min(1, imagePdfLimits.renderSide / Math.max(bitmap.width, bitmap.height))
        const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale))
        const canvas = new OffscreenCanvas(width, height)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('无法创建图片画布。')
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, width, height)
        context.drawImage(bitmap, 0, 0, width, height)
        bitmap.close()
        bitmap = undefined
        const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
        builder.addImage(new Uint8Array(await jpeg.arrayBuffer()), width, height)
        canvas.width = 1
        canvas.height = 1
      } catch (reason) {
        throw new Error(`“${file.name}”处理失败：${reason instanceof Error ? reason.message : '文件可能已损坏，请重新选择。'}`)
      } finally { bitmap?.close() }
    }
    const result = builder.finish()
    self.postMessage({ result }, { transfer: [result.bytes] })
  } catch (reason) { self.postMessage({ error: reason instanceof Error ? reason.message : 'PDF 生成失败，请减少图片后重试。' }) }
}
