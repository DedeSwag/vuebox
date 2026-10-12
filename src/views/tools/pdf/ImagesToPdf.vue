<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import DevTool from '@/components/DevTool.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import { useWorkerTask } from '@/composables/useWorkerTask'
import { imagePdfLimits, movePdfImage, pdfPage, type ImagePdfOptions, type ImagePdfRequest, type ImagePdfResult, type PdfPageSize, type PdfOrientation, type PdfFit } from '@/utils/imagePdf'
import { loadPdfThumbnail } from '@/utils/pdfImageLoader'

interface ImageItem { id: number; file: File; url: string; width: number; height: number }
const images = shallowRef<ImageItem[]>([])
const pageSize = ref<PdfPageSize>('a4')
const width = ref<number | string>(210)
const height = ref<number | string>(297)
const orientation = ref<PdfOrientation>('portrait')
const fit = ref<PdfFit>('contain')
const margin = ref<number | string>(10)
const importing = ref(false)
const importProgress = ref('')
const importErrors = ref<string[]>([])
const formError = ref('')
const feedback = ref('')
const downloadUrl = ref('')
const dragId = ref<number>()
const dragTarget = ref<number>()
let nextId = 0
let importGeneration = 0
let importController: AbortController | undefined
const { result, busy, error, run, reset } = useWorkerTask<ImagePdfRequest, ImagePdfResult>(
  () => new Worker(new URL('../../../workers/imagePdf.worker.ts', import.meta.url), { type: 'module' }), 60000,
)
const number = (value: number | string) => String(value).trim() === '' ? NaN : Number(value)
const options = computed<ImagePdfOptions>(() => ({ pageSize: pageSize.value, width: number(width.value), height: number(height.value), orientation: orientation.value, fit: fit.value, margin: number(margin.value) }))
const totalBytes = computed(() => images.value.reduce((sum, image) => sum + image.file.size, 0))
const pageLabel = computed(() => {
  try { const page = pdfPage(options.value); return `${page.width} × ${page.height} mm` }
  catch { return '请检查页面设置' }
})
function releaseDownload() {
  if (downloadUrl.value) URL.revokeObjectURL(downloadUrl.value)
  downloadUrl.value = ''
}
function invalidate() { reset(); releaseDownload(); formError.value = ''; feedback.value = '' }
watch([images, options], invalidate, { flush: 'sync' })
watch(result, value => {
  releaseDownload()
  if (value) downloadUrl.value = URL.createObjectURL(new Blob([value.bytes], { type: 'application/pdf' }))
}, { flush: 'sync' })

async function addFiles(files: File[]) {
  if (!files.length || importing.value) return
  invalidate()
  importErrors.value = []
  const remaining = imagePdfLimits.files - images.value.length
  if (files.length > remaining) importErrors.value.push(`最多保留 50 张图片，本次仅处理前 ${remaining} 张；其余图片未添加。`)
  const selected = files.slice(0, remaining)
  if (!selected.length) return
  const id = ++importGeneration
  importController = new AbortController()
  const signal = importController.signal
  importing.value = true
  for (const [index, file] of selected.entries()) {
    if (id !== importGeneration) return
    importProgress.value = `正在读取图片 ${index + 1} / ${selected.length}…`
    try {
      if (totalBytes.value + file.size > imagePdfLimits.totalBytes) throw new Error('图片总大小超过 80 MiB，请删除部分图片或分批生成。')
      const image = await loadPdfThumbnail(file, signal)
      if (id !== importGeneration) return
      images.value = [...images.value, { id: ++nextId, file, url: URL.createObjectURL(image.blob), width: image.width, height: image.height }]
    } catch (reason) {
      if (id !== importGeneration) return
      importErrors.value.push(`“${file.name}”：${reason instanceof Error ? reason.message : '读取失败，请重试。'}`)
    }
  }
  if (id === importGeneration) { importing.value = false; importProgress.value = ''; importController = undefined }
}
function selectFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  void addFiles(files)
}
function dropFiles(event: DragEvent) {
  if (event.dataTransfer?.files.length) void addFiles(Array.from(event.dataTransfer.files))
}
function removeImage(id: number) {
  const image = images.value.find(item => item.id === id)
  if (image) URL.revokeObjectURL(image.url)
  images.value = images.value.filter(item => item.id !== id)
}
function clear() {
  importGeneration++
  importController?.abort()
  importController = undefined
  importing.value = false
  importProgress.value = ''
  importErrors.value = []
  for (const image of images.value) URL.revokeObjectURL(image.url)
  images.value = []
  dragId.value = undefined
  dragTarget.value = undefined
  invalidate()
}
function move(from: number, to: number) {
  if (from === to || to < 0 || to >= images.value.length) return
  images.value = movePdfImage(images.value, from, to)
  feedback.value = `已移至第 ${to + 1} 页`
}
function startDrag(event: DragEvent, id: number) {
  dragId.value = id
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-vuebox-pdf-image', String(id)) }
}
function endDrag() { dragId.value = undefined; dragTarget.value = undefined }
function pointerStart(event: PointerEvent, id: number) {
  if (event.button !== 0) return
  event.preventDefault()
  dragId.value = id
  dragTarget.value = id
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function pointerMove(event: PointerEvent) {
  if (dragId.value === undefined) return
  const card = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-image-id]')
  if (card) dragTarget.value = Number(card.dataset.imageId)
}
function pointerEnd(event: PointerEvent) {
  const from = images.value.findIndex(image => image.id === dragId.value)
  const to = images.value.findIndex(image => image.id === dragTarget.value)
  if (from >= 0 && to >= 0) move(from, to)
  const handle = event.currentTarget as HTMLElement
  if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId)
  endDrag()
}
function dropImage(event: DragEvent, id: number) {
  if (event.dataTransfer?.files.length) { dropFiles(event); return }
  const from = images.value.findIndex(image => image.id === dragId.value)
  const to = images.value.findIndex(image => image.id === id)
  if (from >= 0 && to >= 0) move(from, to)
  endDrag()
}
function generate() {
  if (importing.value || busy.value) return
  invalidate()
  if (!images.value.length) { formError.value = '请先添加至少一张图片。'; return }
  try {
    pdfPage(options.value)
    run({ files: images.value.map(image => image.file), options: { ...options.value } })
  } catch (reason) { formError.value = reason instanceof Error ? reason.message : '请检查页面设置。' }
}
function cancel() { invalidate(); feedback.value = '已取消生成，可调整设置后重试。' }
onBeforeUnmount(clear)
</script>

<template>
  <DevTool title="图片转PDF" description="多张图片合并为一个 PDF · 自由排序与排版 · 文件仅在浏览器本地处理">
    <div class="pdf-layout">
      <section class="box settings-panel" aria-labelledby="pdf-settings-title">
        <div class="box-head"><h2 id="pdf-settings-title">上传与配置</h2><span class="muted">一张图片一页</span></div>
        <div class="upload-zone" @dragover.prevent @drop.prevent="dropFiles">
          <svg viewBox="0 0 32 32" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="4" y="4" width="24" height="24" rx="4" /><circle cx="12" cy="12" r="2" /><path d="m5 25 8-9 6 6 4-4 5 5" /></svg>
          <label for="pdf-images">选择或拖入多张图片<input id="pdf-images" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif" multiple :disabled="importing" @change="selectFiles" /></label>
          <p class="muted">JPG / PNG / WebP / GIF<br />最多 50 张，单张 15 MiB，总计 80 MiB</p>
        </div>
        <p v-if="importing" class="note" role="status">{{ importProgress }}</p>
        <div v-if="importErrors.length" class="error import-errors" role="alert"><p v-for="(message, index) in importErrors" :key="index">{{ message }}</p></div>
        <form novalidate @submit.prevent="generate">
          <div class="settings-grid">
            <label for="pdf-page-size">页面尺寸<select id="pdf-page-size" v-model="pageSize"><option value="a4">A4（210 × 297 mm）</option><option value="custom">自定义宽高</option></select></label>
            <div v-if="pageSize === 'custom'" class="custom-dimensions"><label for="pdf-width">宽度（mm）<input id="pdf-width" v-model="width" type="number" min="20" max="1000" step="any" inputmode="decimal" /></label><label for="pdf-height">高度（mm）<input id="pdf-height" v-model="height" type="number" min="20" max="1000" step="any" inputmode="decimal" /></label><p class="muted">20～1000 mm；方向决定长短边的排列。</p></div>
            <div class="direction-field"><span id="pdf-direction-label">页面方向</span><SegmentedControl v-model="orientation" label="页面方向" :options="[{ value: 'portrait', label: '纵向' }, { value: 'landscape', label: '横向' }]" /></div>
            <label for="pdf-fit">图片适配<select id="pdf-fit" v-model="fit"><option value="contain">等比缩放 · 保留留白</option><option value="cover">铺满 · 居中裁剪</option></select></label>
            <label for="pdf-margin">页面边距（mm）<input id="pdf-margin" v-model="margin" type="number" min="0" step="any" inputmode="decimal" /></label>
          </div>
          <p class="muted layout-hint">{{ pageLabel }} · {{ fit === 'contain' ? '完整显示图片，不拉伸、不裁剪。' : '铺满边距内区域，超出部分居中裁剪。' }}</p>
          <div class="controls pdf-actions"><button class="button-primary" type="submit" :disabled="!images.length || busy || importing">{{ busy ? '正在生成…' : '生成 PDF' }}</button><a v-if="downloadUrl" class="button-link" :href="downloadUrl" download="images.pdf">下载 PDF</a><button v-else type="button" disabled>下载 PDF</button><button v-if="busy" type="button" @click="cancel">取消生成</button></div>
        </form>
        <p v-if="formError || error" class="error" role="alert">{{ formError || error }}</p>
        <p v-if="busy" class="note" role="status">正在本地处理 {{ images.length }} 张图片并生成 PDF…</p>
        <p v-if="result" class="success" role="status">PDF 已生成 · {{ result.pages }} 页 · {{ (result.bytes.byteLength / 1024 / 1024).toFixed(2) }} MiB</p>
        <p v-if="feedback" class="muted feedback" role="status">{{ feedback }}</p>
        <div class="note rules"><p>修改图片、顺序或配置后，请重新生成 PDF。</p><p>GIF 使用第一帧，透明区域填充白色。生成时图片最长边限制为 2400 px，并以高质量 JPEG 写入 PDF。</p><p>超出 2400 万像素或单边 16384 px 的图片需先缩小。</p></div>
      </section>
      <section class="box preview-panel" aria-labelledby="pdf-list-title" @dragover.prevent @drop.prevent="dropFiles">
        <div class="box-head"><div><h2 id="pdf-list-title">图片预览列表 <span class="count">{{ images.length }}</span></h2><p class="muted list-summary">{{ images.length ? `共 ${(totalBytes / 1024 / 1024).toFixed(2)} MiB · 按列表顺序生成` : '添加图片后，在这里安排页面顺序' }}</p></div><button type="button" :disabled="!images.length && !importing && !importErrors.length" @click="clear">清空全部</button></div>
        <p v-if="images.length" class="muted sort-hint">拖拽卡片调整顺序，也可使用上移 / 下移按钮。</p>
        <ol v-if="images.length" class="image-list">
          <li v-for="(image, index) in images" :key="image.id" :data-image-id="image.id" class="image-card" :class="{ 'drag-target': dragTarget === image.id && dragId !== image.id }" draggable="true" @dragstart="startDrag($event, image.id)" @dragend="endDrag" @dragover.prevent="dragTarget = image.id" @dragleave="dragTarget = undefined" @drop.stop.prevent="dropImage($event, image.id)">
            <div class="thumbnail"><img :src="image.url" :alt="`第 ${index + 1} 页：${image.file.name}`" draggable="false" /></div>
            <div class="image-info"><div class="image-heading"><span class="page-index">第 {{ index + 1 }} 页</span><button class="drag-handle" type="button" :aria-label="`拖动第 ${index + 1} 页排序，也可按方向键上下移动`" title="拖动排序，或按上下方向键" @pointerdown="pointerStart($event, image.id)" @pointermove="pointerMove" @pointerup="pointerEnd" @pointercancel="endDrag" @lostpointercapture="endDrag" @keydown.up.prevent="move(index, index - 1)" @keydown.down.prevent="move(index, index + 1)">⠿</button></div><p class="file-name" :title="image.file.name">{{ image.file.name }}</p><p class="muted">{{ image.width }} × {{ image.height }} px · {{ (image.file.size / 1024).toFixed(1) }} KiB</p><div class="image-actions"><button type="button" :disabled="index === 0" :aria-label="`上移第 ${index + 1} 页`" @click="move(index, index - 1)">上移</button><button type="button" :disabled="index === images.length - 1" :aria-label="`下移第 ${index + 1} 页`" @click="move(index, index + 1)">下移</button><button type="button" :aria-label="`删除第 ${index + 1} 页`" @click="removeImage(image.id)">删除</button></div></div>
          </li>
        </ol>
        <div v-else class="empty-list"><svg viewBox="0 0 48 48" width="60" height="60" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M12 6h17l8 8v28H12zM29 6v9h8M18 24h13M18 31h13" /><path d="M7 12v31h24" /></svg><p>把图片整理成一本 PDF</p><span class="muted">每张图片独立一页，顺序由你决定</span></div>
      </section>
    </div>
  </DevTool>
</template>

<style scoped>
@layer components {
.pdf-layout { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); gap: 22px; align-items: start; }
.settings-panel, .preview-panel { min-width: 0; }
.upload-zone { display: grid; justify-items: center; gap: 12px; padding: 24px 14px; border: 1px dashed var(--accent-border); border-radius: 10px; background: var(--accent-bg); text-align: center; }
.upload-zone svg { color: var(--accent); }
.upload-zone label { width: 100%; }
.upload-zone input { width: 100%; font-size: 12px; background: var(--bg); }
.settings-grid { display: grid; gap: 18px; margin-top: 24px; }
.settings-grid :is(input, select) { width: 100%; }
.custom-dimensions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.custom-dimensions p { grid-column: 1 / -1; }
.direction-field { display: grid; gap: 7px; color: var(--text-h); }
.layout-hint { margin-top: 12px; line-height: 1.8; }
.pdf-actions { margin-top: 22px; }
.rules { margin-bottom: 0; }
.rules p + p, .import-errors p + p { margin-top: 8px; }
.import-errors { max-height: 220px; overflow: auto; }
.preview-panel { position: sticky; top: 88px; }
.count { display: inline-block; min-width: 24px; text-align: center; background: var(--accent-bg); color: var(--accent); border-radius: 5px; font: 12px/24px var(--mono); margin-left: 6px; }
.list-summary { margin-top: 6px; }
.sort-hint { margin: 12px 0; }
.image-list { display: grid; gap: 12px; list-style: none; margin: 0; padding: 0; max-height: 720px; overflow: auto; }
.image-card { display: flex; gap: 14px; padding: 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--social-bg); cursor: grab; }
.image-card.drag-target { border-color: var(--accent); outline: 2px solid var(--accent-border); outline-offset: -2px; }
.thumbnail { display: grid; place-items: center; flex: 0 0 90px; width: 90px; height: 108px; padding: 6px; background: var(--image-base); border: 1px solid var(--border); border-radius: 5px; }
.thumbnail img { display: block; max-width: 100%; max-height: 94px; object-fit: contain; }
.image-info { min-width: 0; flex: 1; }
.image-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.drag-handle { touch-action: none; cursor: grab; }
.page-index { color: var(--accent); font-size: 12px; font-weight: 600; }
.file-name { color: var(--text-h); overflow-wrap: anywhere; margin: 4px 0; }
.image-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.image-actions button { font-size: 12px; }
.empty-list { display: grid; justify-items: center; align-content: center; text-align: center; gap: 14px; padding: 30px 10px; min-height: 340px; color: var(--text); }
.empty-list svg { color: var(--accent); opacity: .6; }
@media (max-width: 1000px) { .pdf-layout { grid-template-columns: minmax(0, 1fr); } .preview-panel { position: static; } }
@media (max-width: 420px) { .thumbnail { flex-basis: 64px; width: 64px; height: 88px; } .thumbnail img { max-height: 74px; } .image-card { gap: 10px; padding: 10px; } .custom-dimensions { grid-template-columns: minmax(0, 1fr); } }
}
</style>
