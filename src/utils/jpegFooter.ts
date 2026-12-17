// 仅支持基线 JPEG 的单次交错扫描（YCbCr 4:2:0）。一个 MCU 含 4 个亮度块和两个色度块。
// 起始行从白色边缘开始，调用方会复核结果。保留第一个白色 MCU，重复其后
// “DC 差值为 0、AC 全为 0”的编码。正文和量化表直接沿用原始字节，无需重新编码。
export const mcuSize = 16

function readTables(bytes: Uint8Array, start: number, end: number, tables: Map<number, Map<number, number>>) {
  let pos = start
  while (pos < end) {
    const id = bytes[pos++]!
    if (pos + 16 > end || (id & 0xec) !== 0) return false
    const table = new Map<number, number>()
    const counts = pos
    pos += 16
    // 加一个前导 1，使不同长度的 Huffman 码可作为同一张表的键。
    let code = 1
    for (let length = 0; length < 16; length++) {
      code *= 2
      const count = bytes[counts + length]!
      if (pos + count > end || code + count >= 2 ** (length + 2)) return false
      for (let n = 0; n < count; n++) table.set(code++, bytes[pos++]!)
    }
    tables.set(id, table)
  }
  return true
}

export function blankJpegFooter(bytes: Uint8Array, width: number, height: number, startY: number) {
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217
    || !Number.isInteger(startY) || startY % mcuSize || startY <= 0 || startY >= height || width < 32) return
  const tables = new Map<number, Map<number, number>>()
  const blocks: { dc: Map<number, number>; ac: Map<number, number> }[] = []
  const word = (i: number) => bytes[i]! * 256 + bytes[i + 1]!
  let pos = 2, frame = false
  while (pos + 4 < bytes.length) {
    if (bytes[pos++] !== 255) return
    const marker = bytes[pos++]!
    const end = pos + word(pos)
    pos += 2
    if (end < pos || end > bytes.length) return
    if (marker === 0xc0) {
      if (frame || end - pos !== 15 || bytes[pos] !== 8 || word(pos + 1) !== height || word(pos + 3) !== width
        || bytes[pos + 5] !== 3 || bytes[pos + 6] !== 1 || bytes[pos + 9] !== 2 || bytes[pos + 12] !== 3
        || bytes[pos + 7] !== 0x22 || bytes[pos + 10] !== 0x11 || bytes[pos + 13] !== 0x11) return
      frame = true
    } else if (marker === 0xc4) {
      if (!readTables(bytes, pos, end, tables)) return
    } else if (marker === 0xda) {
      if (!frame || end - pos !== 10 || bytes[pos] !== 3 || bytes[pos + 7] !== 0 || word(pos + 8) !== 0x3f00) return
      for (let i = 0; i < 3; i++) {
        if (bytes[pos + 1 + i * 2] !== i + 1) return
        const selector = bytes[pos + 2 + i * 2]!
        const dc = tables.get(selector >> 4), ac = tables.get(16 + (selector & 15))
        if (!dc || !ac) return
        for (let n = 0; n < (i === 0 ? 4 : 1); n++) blocks.push({ dc, ac })
      }
      pos = end
      break
    } else if (marker !== 0xdb && marker !== 0xfe && (marker < 0xe0 || marker > 0xef)) return
    pos = end
  }
  if (!blocks.length) return

  let bit = 0
  const blank: number[] = []
  const columns = Math.ceil(width / mcuSize)
  const keep = columns * (startY / mcuSize) + 1
  function symbol(table: Map<number, number>, record: boolean) {
    let code = 1
    for (let length = 0; length < 16; length++) {
      if (pos >= bytes.length - 2) return
      const value = (bytes[pos]! >> (7 - bit)) & 1
      if (record) blank.push(value)
      if (++bit === 8) {
        bit = 0
        if (bytes[pos++] === 255 && bytes[pos++] !== 0) return
      }
      code = code * 2 + value
      const result = table.get(code)
      if (result !== undefined) return result
    }
  }
  function skip(bits: number) {
    bit += bits
    while (bit >= 8) {
      bit -= 8
      if (bytes[pos++] === 255 && bytes[pos++] !== 0) return false
    }
    return pos < bytes.length
  }
  // 只读码长，跳过系数值。处理 JPEG 熵编码中 0xff 后的填充字节。
  let prefix = 0, used = 0
  for (let unit = 0; unit <= keep; unit++) {
    const record = unit === keep
    if (record) { prefix = pos; used = bit }
    for (const { dc, ac } of blocks) {
      const size = symbol(dc, record)
      if (size === undefined || size > 11 || (record && size !== 0) || !skip(size)) return
      for (let k = 1; k < 64;) {
        const token = symbol(ac, record)
        if (token === 0) break
        if (token === undefined || record || (token & 15) > 10 || (!(token & 15) && token !== 0xf0) || !skip(token & 15)) return
        k += (token >> 4) + 1
        if (k > 64) return
      }
    }
  }
  const tail: number[] = []
  let current = bytes[prefix]! >>> (8 - used)
  function write(value: number) {
    current = current * 2 + value
    if (++used < 8) return
    tail.push(current)
    if (current === 255) tail.push(0)
    used = current = 0
  }
  for (let unit = keep; unit < columns * Math.ceil(height / mcuSize); unit++) {
    for (const value of blank) write(value)
  }
  while (used) write(1)
  tail.push(255, 217)
  const result = new Uint8Array(prefix + tail.length)
  result.set(bytes.subarray(0, prefix))
  result.set(tail, prefix)
  return result
}
