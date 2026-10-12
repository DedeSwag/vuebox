import { encodeQr } from '../utils/qrEncoder'
import type { QrRequest } from '../utils/qrCode'

self.onmessage = (event: MessageEvent<QrRequest>) => {
  try { self.postMessage({ result: encodeQr(event.data) }) }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : '二维码生成失败，请重试。' }) }
}
