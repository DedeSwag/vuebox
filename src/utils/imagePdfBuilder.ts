import { jsPDF } from 'jspdf'
import { pdfPage, pdfImagePlacement, type ImagePdfOptions } from './imagePdf.ts'

/** Add one normalized, opaque JPEG per page. The clipping rectangle preserves margins in cover mode. */
export function createImagePdfBuilder(options: ImagePdfOptions) {
  const page = pdfPage(options)
  const pdf = new jsPDF({ unit: 'mm', format: [page.width, page.height], orientation: options.orientation, compress: true, putOnlyUsedFonts: true })
  let pages = 0
  return {
    addImage(bytes: Uint8Array, width: number, height: number) {
      const placement = pdfImagePlacement(width, height, options)
      if (pages) pdf.addPage([page.width, page.height], options.orientation)
      pdf.saveGraphicsState()
      pdf.rect(page.margin, page.margin, page.width - 2 * page.margin, page.height - 2 * page.margin, null)
      pdf.clip()
      pdf.discardPath()
      pdf.addImage(bytes, 'JPEG', placement.x, placement.y, placement.width, placement.height, `page-${pages}`, 'FAST')
      pdf.restoreGraphicsState()
      pages++
    },
    finish() {
      if (!pages) throw new Error('请先添加至少一张图片。')
      return { bytes: pdf.output('arraybuffer'), pages }
    },
  }
}
