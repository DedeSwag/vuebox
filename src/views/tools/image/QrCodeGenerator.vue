<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import DevTool from '@/components/DevTool.vue'
import { useWorkerTask } from '@/composables/useWorkerTask'
import { contrastRatio, parseColor } from '@/utils/color'
import { maxQrCharacters, normalizeQrColor, qrDefaults, qrLogoLayout, qrPixels, validateQrLogo, type QrLevel, type QrMatrix, type QrRequest } from '@/utils/qrCode'

const text = ref('')
const size = ref(256)
const foreground = ref<string>(qrDefaults.foreground)
const background = ref<string>(qrDefaults.background)
const level = ref<QrLevel>('M')
const logoEnabled = ref(true)
const logoPercent = ref(18)
const logo = shallowRef<HTMLImageElement>()
const logoName = ref('')
const logoBusy = ref(false)
const logoError = ref('')
const renderError = ref('')
const feedback = ref('')
const previewUrl = ref('')
const rendering = ref(false)
const pending = ref(false)
const contentError = computed(() => text.value.length > maxQrCharacters ? '内容过长，最多输入 7089 个字符。请缩短内容后重试。' : '')
const { result, busy, error, run, reset } = useWorkerTask<QrRequest, QrMatrix>(
  () => new Worker(new URL('../../../workers/qr.worker.ts', import.meta.url), { type: 'module' }), 5000,
)
const dark = computed(() => normalizeQrColor(foreground.value, qrDefaults.foreground))
const light = computed(() => normalizeQrColor(background.value, qrDefaults.background))
const lowContrast = computed(() => contrastRatio(parseColor(dark.value), parseColor(light.value)) < 3)
const working = computed(() => pending.value || busy.value || rendering.value || (!!text.value && logoEnabled.value && logoBusy.value))
let debounce: ReturnType<typeof setTimeout> | undefined
let renderGeneration = 0
let logoGeneration = 0
let cancelLogo: (() => void) | undefined

function releasePreview() {
  renderGeneration++
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  renderError.value = ''
  rendering.value = false
  feedback.value = ''
}
// This tool intentionally supports live generation, as requested for QR previews.
watch([text, level], () => {
  clearTimeout(debounce)
  pending.value = false
  reset()
  releasePreview()
  if (!text.value) return
  if (contentError.value) return
  pending.value = true
  debounce = setTimeout(() => {
    pending.value = false
    run({ text: text.value, level: level.value })
  }, 150)
}, { flush: 'sync' })

function render() {
  releasePreview()
  if (!result.value || (logoEnabled.value && logoBusy.value)) return
  const id = renderGeneration
  rendering.value = true
  try {
    const canvas = document.createElement('canvas')
    canvas.width = size.value
    canvas.height = size.value
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前浏览器无法生成图片，请使用支持 Canvas 的现代浏览器。')
    context.putImageData(new ImageData(qrPixels(result.value, size.value, dark.value, light.value), size.value, size.value), 0, 0)
    if (logoEnabled.value && logo.value) {
      const placement = qrLogoLayout(result.value.size, size.value, logoPercent.value, logo.value.naturalWidth, logo.value.naturalHeight)
      context.fillStyle = light.value
      context.fillRect(placement.left, placement.left, placement.box, placement.box)
      context.drawImage(logo.value, (size.value - placement.width) / 2, (size.value - placement.height) / 2, placement.width, placement.height)
    }
    canvas.toBlob(blob => {
      if (id !== renderGeneration) return
      rendering.value = false
      if (!blob) { renderError.value = 'PNG 图片生成失败，请调整设置后重试。'; return }
      previewUrl.value = URL.createObjectURL(blob)
    }, 'image/png')
  } catch (reason) {
    rendering.value = false
    renderError.value = reason instanceof Error ? reason.message : '二维码绘制失败，请重试。'
  }
}
watch([result, size, dark, light, logoEnabled, logoPercent, logo, logoBusy], render, { flush: 'sync' })

function readLogo(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    const finish = (message?: string) => {
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      URL.revokeObjectURL(url)
      cancelLogo = undefined
      if (message) { image.src = ''; reject(new Error(message)) }
      else resolve(image)
    }
    const timer = setTimeout(() => finish('Logo 图片加载超时，请尝试更小的图片。'), 10000)
    cancelLogo = () => finish('已取消图片读取。')
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 4_000_000 || Math.max(image.naturalWidth, image.naturalHeight) > 4096) {
        finish('Logo 图片尺寸过大或无效，请选择 400 万像素以内、单边不超过 4096 像素的图片。')
      } else finish()
    }
    image.onerror = () => finish('Logo 图片加载失败，文件可能损坏或格式不受支持，请重新选择。')
    image.src = url
  })
}
async function selectLogo(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const id = ++logoGeneration
  cancelLogo?.()
  logoBusy.value = true
  logo.value = undefined
  logoName.value = ''
  logoError.value = ''
  try {
    validateQrLogo(file)
    const image = await readLogo(file)
    if (id !== logoGeneration) return
    logo.value = image
    logoName.value = file.name
  } catch (reason) {
    if (id === logoGeneration) logoError.value = reason instanceof Error ? reason.message : 'Logo 图片加载失败，请重新选择。'
  } finally {
    if (id === logoGeneration) logoBusy.value = false
  }
}
function removeLogo() {
  logoGeneration++
  cancelLogo?.()
  logo.value = undefined
  logoName.value = ''
  logoError.value = ''
  logoBusy.value = false
}
function clearInput() {
  text.value = ''
  clearTimeout(debounce)
  pending.value = false
  reset()
  logoGeneration++
  cancelLogo?.()
  logoBusy.value = false
  logoError.value = ''
  releasePreview()
}
function download() {
  if (!previewUrl.value || working.value) return
  const link = document.createElement('a')
  link.href = previewUrl.value
  link.download = `qrcode-${size.value}px.png`
  link.click()
  feedback.value = '已发起 PNG 下载'
}
onBeforeUnmount(() => {
  clearTimeout(debounce)
  logoGeneration++
  cancelLogo?.()
  releasePreview()
})
</script>

<template>
  <DevTool title="二维码生成" description="文本、网址与数字，即时变为二维码 · 实时预览 · 全部在浏览器本地处理">
    <div class="qr-layout">
      <section class="box settings" aria-labelledby="qr-settings-title">
        <div class="box-head"><h2 id="qr-settings-title">内容与样式</h2><span class="muted">实时更新</span></div>
        <label for="qr-content">二维码内容<textarea id="qr-content" v-model="text" placeholder="输入文本、网址或纯数字，例如 https://example.com" spellcheck="false" :aria-invalid="!!error || text.length > maxQrCharacters" aria-describedby="qr-content-hint qr-error" /></label>
        <p id="qr-content-hint" class="muted content-hint">{{ text.length.toLocaleString() }} 字符 · 最多 7089 字符，实际容量随内容与纠错等级变化</p>
        <div class="fields">
          <label for="qr-size">图片尺寸 <span class="field-value">{{ size }} × {{ size }} px</span><input id="qr-size" v-model.number="size" type="range" min="128" max="512" step="1" /><span class="range-labels muted"><span>128 px</span><span>512 px</span></span></label>
          <label for="qr-level">纠错等级<select id="qr-level" v-model="level"><option value="L">L · 低</option><option value="M">M · 中</option><option value="Q">Q · 较高</option><option value="H">H · 高</option></select></label>
          <div class="color-field"><label for="qr-foreground">前景色</label><div class="color-inputs"><input :value="dark" type="color" aria-label="选择前景色" @input="foreground = ($event.target as HTMLInputElement).value" /><input id="qr-foreground" v-model="foreground" spellcheck="false" placeholder="#000000" @blur="foreground = dark" /></div></div>
          <div class="color-field"><label for="qr-background">背景色</label><div class="color-inputs"><input :value="light" type="color" aria-label="选择背景色" @input="background = ($event.target as HTMLInputElement).value" /><input id="qr-background" v-model="background" spellcheck="false" placeholder="#FFFFFF" @blur="background = light" /></div></div>
        </div>
        <p class="muted color-help">支持 3 位或 6 位 HEX；无效颜色自动使用默认黑色 / 白色。</p>
        <div class="logo-settings">
          <div class="box-head"><h2>中心 Logo</h2><label class="check"><input v-model="logoEnabled" type="checkbox" />显示 Logo</label></div>
          <label for="qr-logo" class="logo-upload">选择 Logo 图片<input id="qr-logo" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,image/x-icon" @change="selectLogo" /></label>
          <p class="muted">PNG、JPEG、WebP 等位图，最大 5 MiB / 400 万像素。</p>
          <div v-if="logoName || logoBusy" class="logo-file"><span class="muted">{{ logoBusy ? '正在读取 Logo…' : logoName }}</span><button type="button" @click="removeLogo">移除 Logo</button></div>
          <label for="qr-logo-size" class="logo-size">Logo 大小 <span class="field-value">{{ logoPercent }}%</span><input id="qr-logo-size" v-model.number="logoPercent" type="range" min="10" max="25" step="1" :disabled="!logoEnabled" /></label>
          <p class="muted">占二维码图案宽度的 10%～25%，居中等比缩放。建议搭配 H 级纠错，下载后扫码验证。</p>
          <p v-if="logoError" class="error" role="alert">{{ logoError }}</p>
        </div>
        <div class="controls qr-actions"><button class="button-primary" type="button" :disabled="!previewUrl || working" @click="download">下载 PNG 图片</button><button type="button" @click="clearInput">清空输入框</button></div>
        <p v-if="feedback" role="status" class="muted">{{ feedback }}</p>
      </section>
      <section class="box preview-card" aria-labelledby="qr-preview-title" :aria-busy="working">
        <div class="box-head"><h2 id="qr-preview-title">二维码预览</h2><span class="preview-badge">PNG</span></div>
        <div class="preview-stage">
          <img v-if="previewUrl" :src="previewUrl" :width="size" :height="size" alt="生成的二维码" />
          <div v-else class="preview-empty"><svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6h14v14H6zM28 6h14v14H28zM6 28h14v14H6zM28 28h6v6h8v8H28z" /><path d="M11 11h4v4h-4zM33 11h4v4h-4zM11 33h4v4h-4zM40 28h2v2" /></svg><p>{{ working ? '正在生成预览…' : error || renderError || contentError ? '暂时无法生成二维码' : '输入内容，即可预览二维码' }}</p><span class="muted">支持文本、网址和纯数字</span></div>
        </div>
        <p id="qr-error" class="error" role="alert">{{ contentError || error || renderError }}</p>
        <p v-if="previewUrl" class="preview-caption muted">{{ size }} × {{ size }} px · {{ level }} 级纠错{{ logoEnabled && logo ? ' · 包含 Logo' : '' }}</p>
        <p v-if="lowContrast && text" class="note">前景色与背景色对比度较低，建议使用深色前景、浅色背景，便于扫码。</p>
        <p class="privacy-note muted">内容与图片仅在本地处理，不上传、不保存输入。预览自动适应屏幕，下载保持所选尺寸。</p>
      </section>
    </div>
  </DevTool>
</template>

<style scoped>
@layer components {
.qr-layout { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 22px; align-items: start; }
.settings, .preview-card { min-width: 0; }
.settings textarea { min-height: 130px; }
.content-hint { margin-top: 7px; }
.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; margin-top: 22px; }
.field-value { font: 12px var(--mono); color: var(--text); }
.range-labels { display: flex; justify-content: space-between; }
.settings input[type='range'] { width: 100%; padding: 0; accent-color: var(--accent); min-height: 24px; }
.fields select { width: 100%; }
.color-field { display: grid; gap: 7px; }
.color-inputs { display: flex; gap: 7px; min-width: 0; }
.color-inputs input[type='color'] { flex: 0 0 40px; width: 40px; height: 39px; padding: 3px; cursor: pointer; }
.color-inputs input:not([type='color']) { width: 100%; font-family: var(--mono); }
.color-help { margin-top: 10px; }
.logo-settings { border-top: 1px solid var(--border); margin-top: 22px; padding-top: 20px; }
.logo-upload { padding: 12px; border: 1px dashed var(--accent-border); background: var(--social-bg); border-radius: 8px; margin-bottom: 8px; }
.logo-upload input { width: 100%; padding: 0; border: 0; background: transparent; font-size: 12px; }
.logo-file { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 12px; }
.logo-file span { overflow-wrap: anywhere; min-width: 0; }
.logo-file button { flex-shrink: 0; }
.logo-size { margin: 16px 0 6px; }
.qr-actions { margin-bottom: 0; }
.preview-card { position: sticky; top: 88px; }
.preview-badge { color: var(--accent); background: var(--accent-bg); padding: 3px 9px; border-radius: 6px; font: 12px var(--mono); }
.preview-stage { display: grid; place-items: center; min-height: 310px; padding: 16px; border-radius: 10px; background: var(--social-bg); border: 1px solid var(--border); }
.preview-stage img { display: block; max-width: 100%; height: auto; }
.preview-empty { text-align: center; display: grid; justify-items: center; gap: 12px; color: var(--text); padding: 24px 0; }
.preview-empty svg { color: var(--accent); opacity: .6; }
.preview-caption { text-align: center; margin: 14px 0; }
.privacy-note { margin-top: 20px; line-height: 1.8; }
@media (max-width: 1000px) { .qr-layout { grid-template-columns: minmax(0, 1fr); } .preview-card { position: static; } }
@media (max-width: 420px) { .fields { grid-template-columns: minmax(0, 1fr); } .preview-stage { min-height: 260px; padding: 10px; } }
}
</style>
