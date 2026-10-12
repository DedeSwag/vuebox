import { validatePdfImage, validatePdfDimensions } from './imagePdf.ts'

/** Decode once for a small, static thumbnail. Abort, timeout and errors release the original object URL. */
export function loadPdfThumbnail(file: File, signal: AbortSignal): Promise<{ blob: Blob; width: number; height: number }> {
  validatePdfImage(file)
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('已取消读取。')); return }
    const url = URL.createObjectURL(file)
    const image = new Image()
    let settled = false
    const finish = (error?: Error, value?: { blob: Blob; width: number; height: number }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      image.onload = null
      image.onerror = null
      image.src = ''
      URL.revokeObjectURL(url)
      if (error) reject(error)
      else if (value) resolve(value)
    }
    const abort = () => finish(new Error('已取消读取。'))
    const timer = setTimeout(() => finish(new Error('图片读取超时，请压缩图片或更换文件。')), 12000)
    signal.addEventListener('abort', abort, { once: true })
    image.onerror = () => finish(new Error('图片无法读取，文件可能损坏，请重新选择。'))
    image.onload = () => {
      try {
        const width = image.naturalWidth, height = image.naturalHeight
        validatePdfDimensions(width, height)
        const scale = Math.min(1, 320 / Math.max(width, height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(width * scale))
        canvas.height = Math.max(1, Math.round(height * scale))
        const context = canvas.getContext('2d')
        if (!context) throw new Error('浏览器不支持图片预览，请使用现代浏览器。')
        // The white surface is PDF image content, independent of the UI theme.
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        canvas.toBlob(blob => {
          if (!blob) finish(new Error('缩略图生成失败，请更换图片。'))
          else finish(undefined, { blob, width, height })
        }, 'image/png')
      } catch (reason) { finish(reason instanceof Error ? reason : new Error('图片读取失败。')) }
    }
    image.src = url
  })
}
