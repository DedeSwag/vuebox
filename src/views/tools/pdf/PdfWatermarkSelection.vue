<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { createWatermarkPreview } from '@/utils/pdfWatermarkPreview'
import { watermarkLimits as limits, type Rectangle, type Selection } from '@/utils/pdfWatermark'

const props = defineProps<{ file: File }>()
const selections = defineModel<Selection[]>('selections', { required: true })
const allPages = defineModel<boolean>('allPages', { required: true })
const emit = defineEmits<{ editing: [] }>()
const canvas = ref<HTMLCanvasElement>()
const scroller = ref<HTMLElement>()
const total = ref(0)
const page = ref(1)
const zoom = ref(0)
const aspect = ref(1)
const paperWidth = computed(() => zoom.value ? zoom.value + '%' : `min(100%, ${aspect.value * 64}dvh, ${aspect.value * 750}px)`)
const pan = ref(false)
const masked = ref(false)
const pending = ref(false)
const failure = ref('')
const message = ref('')
const draft = ref<Rectangle>()
const coords = ref([0, 0, 0, 0])
const current = computed(() => selections.value.filter(box => allPages.value || box.page === page.value))
let preview = createWatermarkPreview()
let timer: ReturnType<typeof setTimeout>
let start: { x: number; y: number; id: number } | undefined
let dragPan: { x: number; y: number; id: number } | undefined

function dispose() {
  clearTimeout(timer)
  preview.close()
  cancelDrag()
}
onBeforeUnmount(dispose)
watch(() => props.file, load, { immediate: true })

function load() {
  dispose()
  preview = createWatermarkPreview()
  total.value = 0
  page.value = 1
  zoom.value = 0
  coords.value = [0, 0, 0, 0]
  pan.value = masked.value = false
  void show(1)
}

async function show(number: number) {
  const session = preview
  pending.value = true
  failure.value = message.value = ''
  cancelDrag()
  timer = setTimeout(() => {
    if (session !== preview) return
    dispose()
    failure.value = '预览超时，请拆分文件后重试。'
    pending.value = false
  }, limits.seconds * 1000)
  try {
    if (!total.value) {
      const count = await session.open(props.file)
      if (!count || session !== preview) return
      total.value = count
    }
    if (!canvas.value) return
    await session.render(number, canvas.value)
    if (session !== preview || failure.value || !canvas.value) return
    aspect.value = canvas.value.width / canvas.value.height
    page.value = number
    scroller.value?.scrollTo(0, 0)
  } catch (reason) {
    if (session !== preview || failure.value) return
    failure.value = reason instanceof RangeError ? `仅支持 1～${limits.pages} 页的 PDF。` : '无法预览，请使用新版浏览器并选择未加密、完整的 PDF。'
    session.close()
  } finally {
    if (session === preview) {
      clearTimeout(timer)
      pending.value = false
    }
  }
}

function point(event: PointerEvent) {
  const bounds = canvas.value!.getBoundingClientRect()
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) }
}

function begin(event: PointerEvent) {
  if (start || dragPan || event.button !== 0 || !event.isPrimary) return
  const paper = event.currentTarget as HTMLElement
  if (pan.value) {
    // 触摸屏保留浏览器原生滚动和惯性。
    if (event.pointerType === 'touch' || !scroller.value) return
    dragPan = { x: event.clientX + scroller.value.scrollLeft, y: event.clientY + scroller.value.scrollTop, id: event.pointerId }
    paper.setPointerCapture(event.pointerId)
    return
  }
  if (selections.value.length >= limits.selections) {
    message.value = '选框数量已达上限，请先撤销或清空。'
    return
  }
  emit('editing')
  message.value = ''
  masked.value = false
  start = { ...point(event), id: event.pointerId }
  paper.setPointerCapture(event.pointerId)
}

function move(event: PointerEvent) {
  if (dragPan?.id === event.pointerId) {
    scroller.value?.scrollTo(dragPan.x - event.clientX, dragPan.y - event.clientY)
    return
  }
  if (!start || start.id !== event.pointerId) return
  const end = point(event)
  draft.value = {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
  }
}

function finish(event: PointerEvent) {
  if (event.pointerId === dragPan?.id) return cancelDrag()
  if (event.pointerId !== start?.id) return
  move(event)
  const box = draft.value
  if (box && box.width * canvas.value!.clientWidth >= 2 && box.height * canvas.value!.clientHeight >= 2) {
    addBox(box)
  } else message.value = '请在页面上拖动，框住完整水印。'
  cancelDrag()
}
function cancelDrag() {
  dragPan = undefined
  draft.value = undefined
  start = undefined
}

function addByPercent() {
  const [x, y, width, height] = coords.value.map(value => value / 100) as [number, number, number, number]
  if (!coords.value.every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
    || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
    message.value = '请填写有效百分比，选框不可超出页面。'
    return
  }
  addBox({ x, y, width, height })
}
function addBox(box: Rectangle) {
  if (selections.value.length >= limits.selections) return
  selections.value = [...selections.value, { ...box, page: page.value }]
  message.value = ''
}
function undo() {
  const last = current.value.at(-1)
  selections.value = selections.value.filter(box => box !== last)
  message.value = ''
}
function clearBoxes() {
  selections.value = []
  masked.value = false
  message.value = ''
}
function styleFor(box: Rectangle) {
  return { left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.width * 100 + '%', height: box.height * 100 + '%' }
}
</script>

<template>
  <div class="box-head">
    <h2>框选水印</h2>
    <span class="muted">共 {{ selections.length }} / {{ limits.selections }} 个选框</span>
  </div>
  <p v-if="failure" role="alert" class="error">{{ failure }}</p>
  <button v-if="failure" type="button" @click="load">重新预览</button>
  <div v-if="!failure" class="controls pagination">
    <button type="button" :disabled="pending || page <= 1" @click="show(page - 1)">上一页</button>
    <select v-if="total" aria-label="预览页码" :value="page" :disabled="pending" @change="show(Number(($event.target as HTMLSelectElement).value))">
      <option v-for="n in total" :key="n" :value="n">第 {{ n }} / {{ total }} 页</option>
    </select>
    <button type="button" :disabled="pending || page >= total" @click="show(page + 1)">下一页</button>
    <select v-model.number="zoom" aria-label="预览缩放" :disabled="pending">
      <option :value="0">整页</option>
      <option :value="100">适合宽度</option>
      <option v-for="n in [150, 200, 300]" :key="n" :value="n">{{ n }}%</option>
    </select>
    <button type="button" :aria-pressed="pan" :disabled="pending" @click="pan = !pan">{{ pan ? '恢复框选' : '移动页面' }}</button>
  </div>
  <p v-if="pending" role="status" class="note">正在本地读取页面…</p>
  <div v-show="!pending && !failure" ref="scroller" class="scroll-page">
    <div class="paper" :class="{ pan }" :style="{ width: paperWidth }"
      @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag">
      <canvas ref="canvas" :aria-label="`第 ${page} 页原件预览，可拖动框选水印`" />
      <div v-for="(box, i) in current" :key="i" :style="styleFor(box)" class="selection" :class="{ masked }" />
      <div v-if="draft" class="selection" :style="styleFor(draft)" />
    </div>
  </div>
  <div v-if="!failure && total">
    <div class="controls actions">
      <button type="button" :disabled="!current.length" @click="undo">撤销本页选框</button>
      <button type="button" :disabled="!selections.length" @click="clearBoxes">清空选框</button>
      <button type="button" :aria-pressed="masked" :disabled="!current.length" @click="masked = !masked">{{ masked ? '显示选框' : '预览遮盖' }}</button>
    </div>
    <label class="check"><input v-model="allPages" type="checkbox" />将全部选框应用到所有页面</label>
    <p class="muted help">{{ allPages ? '按各页的相对位置和大小应用，请翻页核对是否遮住正文。' : '默认只处理画过选框的页面，可翻页添加更多选框。' }}</p>
    <details>
      <summary>按百分比输入选框</summary>
      <form class="numbers" @submit.prevent="addByPercent">
        <label v-for="(label, i) of ['距左', '距上', '宽度', '高度']" :key="i">{{ label }} %
          <input v-model.number="coords[i]" required type="number" min="0" max="100" step="any" />
        </label>
        <button type="submit" :disabled="pending || selections.length >= limits.selections">添加选框</button>
      </form>
    </details>
  </div>
  <p v-if="message" role="status" class="error">{{ message }}</p>
</template>

<style scoped>
@layer components {
  .pagination, .actions { font-size: 13px; }
  .scroll-page { overflow: auto; max-height: min(65dvh, 760px); border: 1px solid var(--border); background: var(--social-bg); }
  .paper { position: relative; margin-inline: auto; cursor: crosshair; touch-action: none; user-select: none; }
  .paper.pan { touch-action: auto; cursor: grab; }
  .paper.pan:active { cursor: grabbing; }
  .paper canvas { display: block; width: 100%; height: auto; }
  .selection { position: absolute; pointer-events: none; background: color-mix(in srgb, var(--accent) 18%, transparent); outline: 2px solid var(--accent); }
  .selection.masked { background: var(--image-base); outline: none; }
  .help { margin: 6px 0; line-height: 1.7; }
  .numbers { display: grid; grid-template-columns: repeat(auto-fit, minmax(84px, 1fr)); gap: 8px; align-items: end; margin-top: 8px; }
}
</style>
