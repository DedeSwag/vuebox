<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import DevTool from '@/components/DevTool.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import PdfWatermarkSelection from './PdfWatermarkSelection.vue'
import { useWorkerTask } from '@/composables/useWorkerTask'
import {
  validateWatermarkFile, watermarkLimits as limits,
  type Selection, type WatermarkMode, type WatermarkRequest, type WatermarkResult,
} from '@/utils/pdfWatermark'

const file = shallowRef<File>()
const mode = ref<WatermarkMode>('auto')
const modes = [
  { value: 'auto', label: '自动识别' },
  { value: 'footer', label: '仅底部' },
  { value: 'corner', label: '仅右下角' },
  { value: 'manual', label: '手动框选' },
] as const
const selections = shallowRef<Selection[]>([])
const allPages = ref(false)
const manual = computed(() => mode.value === 'manual')
const inputError = ref('')
const feedback = ref('')
const download = ref('')
const previews = ref<string[]>([])
const { result, busy, error, run, reset } = useWorkerTask<WatermarkRequest, WatermarkResult>(
  () => new Worker(new URL('../../../workers/pdfWatermark.worker.ts', import.meta.url), { type: 'module' }),
  limits.seconds * 1000,
)
const changed = computed(() => result.value?.pages.filter(page => page.kind !== 'skipped').length ?? 0)
const outputName = computed(() => `${file.value?.name.replace(/\.pdf$/i, '')}-去水印.pdf`)
const size = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(2)} MiB`

function releaseUrls() {
  if (download.value) URL.revokeObjectURL(download.value)
  for (const url of previews.value) if (url) URL.revokeObjectURL(url)
  download.value = ''
  previews.value = []
}
watch(result, value => {
  releaseUrls()
  if (value?.bytes) {
    download.value = URL.createObjectURL(new Blob([value.bytes], { type: 'application/pdf' }))
    previews.value = value.pages.map(page => 'preview' in page && page.preview ? URL.createObjectURL(page.preview) : '')
  }
}, { flush: 'sync' })
onBeforeUnmount(releaseUrls)
function invalidate() {
  reset()
  feedback.value = ''
}
watch([mode, selections, allPages], invalidate, { flush: 'sync' })
watch(file, () => {
  selections.value = []
  allPages.value = false
  invalidate()
}, { flush: 'sync' })

function select(files: FileList | null) {
  if (!files?.length) return
  invalidate()
  file.value = undefined
  inputError.value = ''
  try {
    if (files.length !== 1) throw new Error('每次只能处理一份 PDF，请重新选择。')
    validateWatermarkFile(files[0]!)
    file.value = files[0]
  } catch (reason) {
    inputError.value = reason instanceof Error ? reason.message : '请选择有效的 PDF。'
  }
}
function pick(event: Event) {
  const input = event.target as HTMLInputElement
  select(input.files)
  input.value = ''
}
function generate() {
  if (!file.value || busy.value) return
  feedback.value = ''
  if (mode.value === 'manual') {
    if (selections.value.length) run({ file: file.value, mode: 'manual', selections: selections.value, allPages: allPages.value })
  } else run({ file: file.value, mode: mode.value })
}
function clear() {
  invalidate()
  file.value = undefined
  inputError.value = ''
  mode.value = 'auto'
}
function cancel() {
  invalidate()
  feedback.value = '已取消处理，原文件未修改。'
}
</script>

<template>
  <DevTool title="PDF 去水印" description="自动移除扫描全能王页脚水印，或手动框选遮盖。保留原页面尺寸和正文清晰度，文件仅在本机处理。">
    <div class="two-col watermark-layout" :class="{ manual }">
      <form class="box" @submit.prevent="generate">
        <div class="box-head">
          <h2>选择文件</h2>
          <span class="muted">单份 PDF · 最多 {{ limits.pages }} 页</span>
        </div>
        <label class="drop-zone" @dragover.prevent @drop.prevent="select($event.dataTransfer?.files ?? null)">
          <input type="file" accept=".pdf,application/pdf" aria-label="选择 PDF 文件" @change="pick" />
          <svg aria-hidden="true" viewBox="0 0 40 40" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
            <path d="M9 3h14l9 9v24H9zM23 3v10h9M20 30V18m-5 5 5-5 5 5" />
          </svg>
          <strong>{{ file?.name ?? '点击选择或拖入 PDF' }}</strong>
          <span class="muted">{{ file ? `${size(file.size)} · 点击或拖入其他文件替换` : `文件大小不超过 ${limits.fileMiB} MiB` }}</span>
        </label>
        <p v-if="inputError" class="error" role="alert">{{ inputError }}</p>
        <div class="range">
          <span>处理方式</span>
          <SegmentedControl v-model="mode" label="处理方式" :options="modes" />
        </div>
        <div v-if="manual" class="note">
          <p>在原页预览上拖动框选，放大后可切换到「移动页面」。预览最长边 {{ limits.previewSide }} 像素，不影响导出画质。</p>
          <p>完整框住的已知右下角图层会被移除。其余选区用白色遮盖，底层内容仍可恢复，不能用于敏感信息脱敏。</p>
        </div>
        <div class="controls">
          <button v-if="!manual" type="submit" class="button-primary" :disabled="!file || busy">{{ busy ? '处理中…' : '开始去水印' }}</button>
          <button v-if="busy && !manual" type="button" @click="cancel">取消处理</button>
          <button type="button" :disabled="!file && !inputError" @click="clear">清空</button>
        </div>
        <p v-if="error && !manual" class="error" role="alert">{{ error }}</p>
        <p v-if="feedback && !manual" role="status" class="muted">{{ feedback }}</p>
        <p class="muted limits">仅处理未加密、无数字签名的扫描件。单张扫描图上限 2400 万像素，单边不超过 {{ limits.side }} 像素。处理超过 {{ limits.seconds }} 秒会自动停止。</p>
      </form>

      <section v-if="manual" class="box editor" aria-label="手动框选">
        <template v-if="file">
          <PdfWatermarkSelection v-model:selections="selections" v-model:all-pages="allPages" :file="file" @editing="invalidate" />
          <div class="controls">
            <button type="button" class="button-primary" :disabled="!selections.length || busy" @click="generate">{{ busy ? '处理中…' : '开始去水印' }}</button>
            <button v-if="busy" type="button" @click="cancel">取消处理</button>
          </div>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <p v-if="feedback" role="status" class="muted">{{ feedback }}</p>
        </template>
        <p v-else class="note">选择 PDF 后，在这里预览页面并框选水印。</p>
      </section>

      <section v-if="!manual || result || busy" class="box results" aria-labelledby="watermark-results">
        <div class="box-head">
          <h2 id="watermark-results">{{ result || busy ? '处理结果' : '支持的水印' }}</h2>
          <span v-if="result" class="muted">共 {{ result.pages.length }} 页</span>
        </div>
        <p v-if="busy" class="note" role="status">{{ manual ? '正在将选框应用到原始 PDF…' : '正在本地逐页识别水印并检查画质…' }}</p>
        <template v-else-if="result">
          <div v-if="result.bytes" class="summary">
            <p class="success" role="status">已处理 {{ changed }} 页<span v-if="changed < result.pages.length">，另有 {{ result.pages.length - changed }} 页保留原样</span></p>
            <div class="controls">
              <a class="button-link" :href="download" :download="outputName">下载 PDF</a>
              <span class="muted">{{ size(result.bytes.byteLength) }}</span>
            </div>
            <p class="muted">{{ manual ? '选框内已用白色遮盖，原始扫描图未重新压缩。' : '下方展示已移除的内容，请核对后下载副本。' }}</p>
          </div>
          <p v-else class="note" role="status">没有可安全移除的水印，未生成副本。可改用手动框选。</p>
          <button v-if="!manual && changed < result.pages.length" type="button" @click="mode = 'manual'">改用手动框选原件</button>
          <ol class="report" aria-label="逐页处理结果">
            <li v-for="(page, i) in result.pages" :key="i">
              <strong>第 {{ i + 1 }} 页</strong>
              <template v-if="page.kind === 'skipped'">
                <span>保留原页</span>
                <p class="muted">{{ page.reason }}</p>
              </template>
              <span v-else-if="page.kind === 'manual'">已遮盖 {{ page.count }} 个区域{{ page.removedLayer ? '，并移除右下角水印图层' : '' }}</span>
              <template v-else>
                <span>{{ page.kind === 'footer' ? '已清除底部横幅' : page.kind === 'layer' ? '已移除右下角水印图层' : '已移除右下角图片和链接' }}</span>
                <img v-if="previews[i]" :src="previews[i]" :alt="`第 ${i + 1} 页移除的水印`" loading="lazy" />
              </template>
            </li>
          </ol>
        </template>
        <template v-else>
          <div class="example">
            <svg aria-hidden="true" viewBox="0 0 60 72">
              <rect class="sheet" x="7" y="3" width="46" height="66" rx="3" />
              <path d="M15 14h16M15 24h30M15 31h30M15 38h30M15 45h20" />
              <rect class="mark" x="17" y="57" width="26" height="5" rx="1" />
            </svg>
            <div><strong>底部居中横幅</strong><p>识别白底上的彩色标志和标语。清除横幅后逐像素核对周围内容，保留原页脚。</p></div>
          </div>
          <div class="example">
            <svg aria-hidden="true" viewBox="0 0 60 72">
              <rect class="sheet" x="2" y="14" width="56" height="44" rx="3" />
              <path d="M9 23h19M9 30h42M9 37h42M9 44h17" />
              <rect class="mark" x="35" y="47" width="18" height="6" rx="1" />
            </svg>
            <div><strong>右下角二维码水印</strong><p>识别独立水印图层或带扫描全能王链接的图片，保留正文原图。</p></div>
          </div>
          <p class="note">不裁剪页面，不重新压缩正文。未识别的水印可用「手动框选」遮盖，支持应用到所有页面。</p>
        </template>
      </section>
    </div>
  </DevTool>
</template>

<style scoped>
@layer components {
  .watermark-layout.manual { grid-template-columns: minmax(308px, .77fr) minmax(0, 1.23fr); align-items: start; }
  .manual .results { grid-column: 1 / -1; }
  .note p { margin: 0; }
  .note p + p { margin-top: 8px; }
  .range :deep(.segmented-control) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .drop-zone {
    position: relative;
    padding: 24px 12px;
    align-items: center;
    text-align: center;
    background: var(--accent-bg);
    border: 1px dashed var(--accent-border);
    border-radius: 10px;
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .drop-zone:focus-within { outline: 2px solid var(--accent); outline-offset: 3px; }
  .drop-zone svg { color: var(--accent); }
  .drop-zone strong { max-width: 100%; }
  .drop-zone input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
  .range { display: flex; flex-direction: column; gap: 10px; margin-top: 20px; color: var(--text-h); }
  .limits, .example p, .report p { line-height: 1.8; margin: 4px 0 0; }
  .example { display: flex; gap: 16px; padding: 16px 0; align-items: center; }
  .example + .example { border-top: 1px solid var(--border); }
  .example p { font-size: 13px; }
  .example svg { width: 56px; flex: none; fill: none; stroke: var(--text); stroke-width: 1.5; }
  .sheet { fill: var(--social-bg); stroke: var(--border); }
  .mark { stroke: var(--accent); fill: var(--accent-bg); }
  .summary p { margin: 0; }
  .report { list-style: none; max-height: 480px; overflow: auto; padding: 0; margin: 14px 0 0; }
  .report li { border-top: 1px solid var(--border); padding: 12px 0; font-size: 13px; }
  .report strong { margin-right: 12px; }
  .report img { display: block; margin-top: 8px; max-width: 100%; max-height: 72px; border-radius: 4px; }
  @media (max-width: 980px) {
    .watermark-layout.two-col { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 360px) {
    .example { gap: 10px; }
  }
}
</style>
