import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { validateWatermarkFile, watermarkLimits } from './pdfWatermark.ts'

// 预览与导出完全分离。PDF.js 只渲染正在框选的一页，导出始终由 Worker 读取原文件。
export function createWatermarkPreview() {
  let loading: PDFDocumentLoadingTask | undefined
  let doc: PDFDocumentProxy | undefined
  let rendering: RenderTask | undefined
  let closed = false

  async function open(file: File) {
    validateWatermarkFile(file)
    const [pdfjs, data] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), file.arrayBuffer()])
    if (closed) return
    pdfjs.GlobalWorkerOptions.workerSrc = workerSrc
    loading = pdfjs.getDocument({
      data, verbosity: 0, useWorkerFetch: false, useWasm: false, stopAtErrors: true,
      maxImageSize: watermarkLimits.pixels, canvasMaxAreaInBytes: watermarkLimits.pixels * 4,
    })
    doc = await loading.promise
    if (closed) return
    if (doc.numPages < 1 || doc.numPages > watermarkLimits.pages) throw new RangeError()
    return doc.numPages
  }

  async function render(pageNumber: number, canvas: HTMLCanvasElement) {
    if (!doc || closed) return
    const page = await doc.getPage(pageNumber)
    if (closed) return
    const size = page.getViewport({ scale: 1 })
    const scale = watermarkLimits.previewSide / Math.max(size.width, size.height)
    const viewport = page.getViewport({ scale })
    canvas.width = Math.max(1, Math.round(viewport.width))
    canvas.height = Math.max(1, Math.round(viewport.height))
    try {
      rendering = page.render({ canvas, viewport })
      await rendering.promise
    } finally {
      rendering = undefined
      page.cleanup()
    }
  }

  function close() {
    if (closed) return
    closed = true
    rendering?.cancel()
    void loading?.destroy().catch(() => {})
    doc = undefined
  }
  return { open, render, close }
}
