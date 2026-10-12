import QRCode from 'qrcode'
import { maxQrCharacters, type QrMatrix, type QrRequest } from './qrCode.ts'

export function encodeQr({ text, level }: QrRequest): QrMatrix {
  if (!text.length) throw new Error('请输入二维码内容。')
  if (text.length > maxQrCharacters) throw new Error('内容过长，最多输入 7089 个字符；实际容量取决于内容和纠错等级。')
  if (!['L', 'M', 'Q', 'H'].includes(level)) throw new Error('请选择有效的纠错等级。')
  try {
    const code = QRCode.create(text, { errorCorrectionLevel: level })
    return { size: code.modules.size, data: new Uint8Array(code.modules.data) }
  } catch {
    throw new Error('内容过长，已超出当前纠错等级的二维码容量。请缩短内容或降低纠错等级。')
  }
}
