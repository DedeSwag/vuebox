import type { WatermarkRequest } from '../utils/pdfWatermark'
import { removePdfWatermarks } from '../utils/pdfWatermarkProcessor'

self.onmessage = async (event: MessageEvent<WatermarkRequest>) => {
  try {
    const result = await removePdfWatermarks(event.data)
    self.postMessage({ result }, { transfer: result.bytes ? [result.bytes] : [] })
  } catch (reason) {
    const error = reason instanceof Error && /[\u4e00-\u9fff]/.test(reason.message)
      ? reason.message : 'PDF 处理失败，请检查文件是否损坏或拆分后重试。'
    self.postMessage({ error })
  }
}
