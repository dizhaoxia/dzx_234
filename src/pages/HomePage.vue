<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue'
import { useFileHash } from '@/composables/useFileHash'
import { useChunkUpload, type ChunkState } from '@/composables/useChunkUpload'
import { formatFileSize } from '@/lib/utils'

const { hashProgress, fileHash, isCalculating, calculateHash, cancelHash } = useFileHash()
const {
  uploadProgress,
  isUploading,
  isPaused,
  chunkStatuses,
  totalChunks,
  uploadedCount,
  progressText,
  logs,
  useMockApiFlag,
  startUpload,
  pauseUpload,
  resumeUpload,
  mergeChunks,
  checkFileExists,
  reset,
  resetLogs,
} = useChunkUpload()

const selectedFile = ref<File | null>(null)
const concurrency = ref(3)
const uploadResult = ref<{ success: boolean; url?: string; message?: string } | null>(null)
const isInstantUpload = ref(false)
const isMerging = ref(false)
const errorMessage = ref('')
const logContainerRef = ref<HTMLDivElement | null>(null)
const isRestarting = ref(false)

const fileSizeText = computed(() => {
  if (!selectedFile.value) return ''
  return formatFileSize(selectedFile.value.size)
})

const canStart = computed(() => {
  return selectedFile.value && !isCalculating.value && !isUploading.value
})

const chunkGridCols = computed(() => {
  const count = totalChunks.value
  if (count <= 0) return 1
  if (count <= 20) return 10
  if (count <= 50) return 10
  if (count <= 100) return 15
  return 20
})

const chunkStats = computed(() => {
  const stats = { pending: 0, uploading: 0, done: 0, error: 0, retrying: 0 }
  chunkStatuses.value.forEach((c) => {
    stats[c.status]++
  })
  return stats
})

function getChunkStatusClass(status: string): string {
  switch (status) {
    case 'done':
      return 'chunk-done'
    case 'uploading':
      return 'chunk-uploading'
    case 'retrying':
      return 'chunk-retrying'
    case 'error':
      return 'chunk-error'
    default:
      return 'chunk-pending'
  }
}

function getChunkStatusLabel(status: ChunkState): string {
  switch (status) {
    case 'pending': return '等待中'
    case 'uploading': return '上传中'
    case 'done': return '成功'
    case 'error': return '失败'
    case 'retrying': return '重试中'
  }
}

function getLogClass(type: string): string {
  switch (type) {
    case 'success': return 'log-success'
    case 'warning': return 'log-warning'
    case 'error': return 'log-error'
    default: return 'log-info'
  }
}

watch(
  () => logs.value.length,
  async () => {
    await nextTick()
    if (logContainerRef.value) {
      logContainerRef.value.scrollTop = logContainerRef.value.scrollHeight
    }
  },
)

function handleFileSelect(e: Event) {
  const target = e.target as HTMLInputElement
  if (target.files && target.files.length > 0) {
    selectedFile.value = target.files[0]
    resetState()
  }
}

function handleDrop(e: DragEvent) {
  e.preventDefault()
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    selectedFile.value = e.dataTransfer.files[0]
    resetState()
  }
}

function handleDragOver(e: DragEvent) {
  e.preventDefault()
}

function resetState() {
  reset()
  resetLogs()
  uploadResult.value = null
  isInstantUpload.value = false
  isMerging.value = false
  errorMessage.value = ''
  isRestarting.value = false
}

async function handleStart() {
  if (!selectedFile.value) return
  errorMessage.value = ''

  try {
    resetLogs()
    const hash = await calculateHash(selectedFile.value)

    const existResult = await checkFileExists(hash)
    if (existResult.exists && existResult.url) {
      isInstantUpload.value = true
      uploadResult.value = {
        success: true,
        url: existResult.url,
        message: '秒传成功！文件已存在服务器',
      }
      return
    }

    await startUpload(selectedFile.value, hash, concurrency.value)

    isMerging.value = true
    const mergeResult = await mergeChunks(hash, selectedFile.value.name, totalChunks.value)
    isMerging.value = false

    if (mergeResult.success) {
      uploadResult.value = {
        success: true,
        url: mergeResult.url,
        message: '上传成功！',
      }
    } else {
      errorMessage.value = '文件合并失败'
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return
    }
    errorMessage.value = err instanceof Error ? err.message : '上传失败'
  }
}

function handlePause() {
  pauseUpload()
}

function handleResume() {
  resumeUpload()
}

function handleCancel() {
  cancelHash()
  pauseUpload()
  resetState()
  selectedFile.value = null
  const fileInput = document.getElementById('file-input') as HTMLInputElement
  if (fileInput) fileInput.value = ''
}

async function handleRestart() {
  if (!selectedFile.value) return
  isRestarting.value = true
  errorMessage.value = ''
  uploadResult.value = null
  isInstantUpload.value = false
  isMerging.value = false

  reset()
  resetLogs()

  try {
    const hash = fileHash.value || await calculateHash(selectedFile.value)
    await startUpload(selectedFile.value, hash, concurrency.value)

    isMerging.value = true
    const mergeResult = await mergeChunks(hash, selectedFile.value.name, totalChunks.value)
    isMerging.value = false
    isRestarting.value = false

    if (mergeResult.success) {
      uploadResult.value = {
        success: true,
        url: mergeResult.url,
        message: '上传成功！',
      }
    } else {
      errorMessage.value = '文件合并失败'
    }
  } catch (err) {
    isRestarting.value = false
    if (err instanceof DOMException && err.name === 'AbortError') {
      return
    }
    errorMessage.value = err instanceof Error ? err.message : '上传失败'
  }
}

function openFilePicker() {
  const fileInput = document.getElementById('file-input') as HTMLInputElement
  if (fileInput) fileInput.click()
}

watch(
  () => chunkStatuses.value.filter((c) => c.status === 'error').length,
  (count) => {
    if (count > 0) {
      errorMessage.value = `有 ${count} 个分片上传失败，请暂停后点击重新上传`
    }
  },
)

onMounted(() => {
  useMockApiFlag.value = true
})
</script>

<template>
  <div class="upload-container">
    <h1 class="upload-title">大文件分片上传器</h1>
    <p class="upload-subtitle">支持断点续传、秒传、并发上传、自动重试、Worker哈希计算</p>

    <div class="api-toggle">
      <label class="toggle-label">
        <input type="checkbox" v-model="useMockApiFlag" />
        <span>使用 Mock API（演示模式）</span>
      </label>
    </div>

    <div
      v-if="!selectedFile"
      class="drop-zone"
      @drop="handleDrop"
      @dragover="handleDragOver"
      @click="openFilePicker"
    >
      <div class="drop-zone-icon">📁</div>
      <div class="drop-zone-text">点击或拖拽文件到此处上传</div>
      <div class="drop-zone-hint">支持任意大小文件 · 5MB/分片</div>
    </div>

    <input
      id="file-input"
      type="file"
      style="display: none"
      @change="handleFileSelect"
    />

    <div v-if="selectedFile" class="file-info">
      <div class="file-info-header">
        <div class="file-icon">📄</div>
        <div class="file-meta">
          <div class="file-name">{{ selectedFile.name }}</div>
          <div class="file-size">{{ fileSizeText }}</div>
        </div>
        <button v-if="!isUploading && !isMerging" class="btn-close" @click="handleCancel">
          ✕
        </button>
      </div>

      <div v-if="isCalculating" class="progress-section">
        <div class="progress-label">
          <span>🧵 Worker 正在计算 MD5...</span>
          <span>{{ hashProgress }}%</span>
        </div>
        <div class="progress-bar">
          <div class="progress-fill hash-progress" :style="{ width: `${hashProgress}%` }"></div>
        </div>
      </div>

      <div v-if="fileHash && !isCalculating" class="hash-info">
        <span class="hash-label">MD5:</span>
        <span class="hash-value">{{ fileHash }}</span>
      </div>

      <div v-if="(isUploading || isPaused || isMerging || uploadResult) && !isCalculating" class="progress-section">
        <div class="progress-label">
          <span v-if="isInstantUpload">⚡ 秒传成功</span>
          <span v-else-if="isMerging">🔗 正在合并分片...</span>
          <span v-else-if="isRestarting">🔄 重新上传中...</span>
          <span v-else-if="isUploading && !isPaused">📤 上传中...</span>
          <span v-else-if="isPaused">⏸️ 已暂停</span>
          <span v-else-if="uploadResult?.success">✅ 上传完成</span>
          <span>{{ uploadProgress }}%</span>
        </div>
        <div class="progress-bar">
          <div class="progress-fill upload-progress" :style="{ width: `${uploadProgress}%` }"></div>
        </div>
        <div v-if="!isInstantUpload" class="progress-count">{{ progressText }} 分片</div>
      </div>

      <div v-if="chunkStatuses.length > 0" class="chunk-stats">
        <span class="stat-item stat-done">✅ {{ chunkStats.done }} 成功</span>
        <span class="stat-item stat-uploading">📤 {{ chunkStats.uploading }} 上传中</span>
        <span class="stat-item stat-retrying">🔄 {{ chunkStats.retrying }} 重试中</span>
        <span class="stat-item stat-pending">⏳ {{ chunkStats.pending }} 等待中</span>
        <span class="stat-item stat-error">❌ {{ chunkStats.error }} 失败</span>
      </div>

      <div v-if="chunkStatuses.length > 0" class="chunk-grid-wrapper">
        <div class="chunk-legend">
          <span class="legend-item"><span class="legend-box chunk-done"></span>成功</span>
          <span class="legend-item"><span class="legend-box chunk-uploading"></span>上传中</span>
          <span class="legend-item"><span class="legend-box chunk-retrying"></span>重试中</span>
          <span class="legend-item"><span class="legend-box chunk-pending"></span>等待中</span>
          <span class="legend-item"><span class="legend-box chunk-error"></span>失败</span>
        </div>
        <div
          class="chunk-grid"
          :style="{ gridTemplateColumns: `repeat(${chunkGridCols}, 1fr)` }"
        >
          <div
            v-for="chunk in chunkStatuses"
            :key="chunk.index"
            class="chunk-item"
            :class="getChunkStatusClass(chunk.status)"
            :title="`分片 ${chunk.index}: ${getChunkStatusLabel(chunk.status)}${chunk.retries ? ` (重试${chunk.retries}次)` : ''}${chunk.error ? ` - ${chunk.error}` : ''}`"
          ></div>
        </div>
      </div>

      <div v-if="logs.length > 0" class="log-section">
        <div class="log-header">
          <span>📋 实时日志</span>
          <button class="btn-clear-log" @click="resetLogs">清空</button>
        </div>
        <div ref="logContainerRef" class="log-container">
          <div
            v-for="log in logs"
            :key="log.id"
            class="log-entry"
            :class="getLogClass(log.type)"
          >
            <span class="log-time">[{{ log.timestamp }}]</span>
            <span class="log-msg">{{ log.message }}</span>
          </div>
        </div>
      </div>

      <div v-if="errorMessage" class="error-message">
        ⚠️ {{ errorMessage }}
      </div>

      <div v-if="uploadResult?.success" class="success-message">
        ✅ {{ uploadResult.message }}
        <a v-if="uploadResult.url" :href="uploadResult.url" target="_blank" class="file-link">
          查看文件
        </a>
      </div>

      <div class="controls">
        <div v-if="!isUploading && !isCalculating && !isMerging && !uploadResult?.success" class="concurrency-control">
          <label>并发数：</label>
          <div class="concurrency-buttons">
            <button
              v-for="n in [1, 2, 3, 4, 5, 6]"
              :key="n"
              class="concurrency-btn"
              :class="{ active: concurrency === n }"
              @click="concurrency = n"
            >
              {{ n }}
            </button>
          </div>
        </div>

        <div class="action-buttons">
          <button
            v-if="canStart && !uploadResult?.success"
            class="btn btn-primary"
            @click="handleStart"
          >
            开始上传
          </button>
          <button
            v-if="isUploading && !isPaused && !isMerging"
            class="btn btn-warning"
            @click="handlePause"
          >
            暂停上传
          </button>
          <button
            v-if="isUploading && isPaused && !isMerging"
            class="btn btn-primary"
            @click="handleResume"
          >
            继续上传
          </button>
          <button
            v-if="(isUploading || isMerging || uploadResult?.success || errorMessage) && !isRestarting"
            class="btn btn-secondary"
            @click="handleRestart"
            :disabled="isMerging && !uploadResult?.success && !errorMessage"
          >
            🔄 重新上传
          </button>
          <button
            v-if="(isUploading || isMerging) && !uploadResult?.success"
            class="btn btn-danger"
            @click="handleCancel"
          >
            取消上传
          </button>
          <button
            v-if="uploadResult?.success || isInstantUpload"
            class="btn btn-primary"
            @click="handleCancel"
          >
            重新选择文件
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.upload-container {
  max-width: 820px;
  margin: 0 auto;
  padding: 40px 24px;
}

.upload-title {
  font-size: 32px;
  font-weight: 700;
  text-align: center;
  margin: 0 0 8px;
  color: #1a1a1a;
}

.upload-subtitle {
  font-size: 14px;
  text-align: center;
  color: #666;
  margin: 0 0 24px;
}

.api-toggle {
  text-align: center;
  margin-bottom: 20px;
}

.toggle-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #606266;
  cursor: pointer;
  background: #f5f7fa;
  padding: 6px 14px;
  border-radius: 20px;
}

.drop-zone {
  border: 2px dashed #c0c4cc;
  border-radius: 12px;
  padding: 60px 24px;
  text-align: center;
  cursor: pointer;
  transition: all 0.3s ease;
  background: #fafafa;
}

.drop-zone:hover {
  border-color: #409eff;
  background: #f0f9ff;
}

.drop-zone-icon {
  font-size: 48px;
  margin-bottom: 16px;
}

.drop-zone-text {
  font-size: 16px;
  color: #333;
  margin-bottom: 8px;
  font-weight: 500;
}

.drop-zone-hint {
  font-size: 13px;
  color: #999;
}

.file-info {
  background: #fff;
  border-radius: 12px;
  padding: 24px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.08);
}

.file-info-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
  padding-bottom: 16px;
  border-bottom: 1px solid #eee;
}

.file-icon {
  font-size: 36px;
  flex-shrink: 0;
}

.file-meta {
  flex: 1;
  min-width: 0;
}

.file-name {
  font-size: 16px;
  font-weight: 600;
  color: #1a1a1a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-size {
  font-size: 13px;
  color: #888;
  margin-top: 4px;
}

.btn-close {
  background: none;
  border: none;
  font-size: 18px;
  cursor: pointer;
  color: #999;
  padding: 4px 8px;
  border-radius: 4px;
  transition: all 0.2s;
}

.btn-close:hover {
  background: #f0f0f0;
  color: #333;
}

.progress-section {
  margin-bottom: 20px;
}

.progress-label {
  display: flex;
  justify-content: space-between;
  font-size: 14px;
  color: #555;
  margin-bottom: 8px;
  font-weight: 500;
}

.progress-bar {
  width: 100%;
  height: 10px;
  background: #e8e8e8;
  border-radius: 5px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 5px;
  transition: width 0.3s ease;
}

.hash-progress {
  background: linear-gradient(90deg, #909399, #606266);
}

.upload-progress {
  background: linear-gradient(90deg, #67c23a, #409eff);
}

.progress-count {
  font-size: 12px;
  color: #888;
  margin-top: 6px;
  text-align: right;
}

.hash-info {
  display: flex;
  gap: 8px;
  font-size: 12px;
  margin-bottom: 20px;
  padding: 8px 12px;
  background: #f5f7fa;
  border-radius: 6px;
}

.hash-label {
  color: #909399;
  flex-shrink: 0;
}

.hash-value {
  color: #606266;
  font-family: 'SF Mono', Monaco, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chunk-stats {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  margin-bottom: 16px;
  padding: 8px 12px;
  background: #f5f7fa;
  border-radius: 6px;
}

.stat-item {
  font-weight: 500;
}

.chunk-grid-wrapper {
  margin-bottom: 20px;
}

.chunk-legend {
  display: flex;
  gap: 16px;
  font-size: 12px;
  color: #666;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.legend-box {
  width: 12px;
  height: 12px;
  border-radius: 3px;
}

.chunk-grid {
  display: grid;
  gap: 4px;
}

.chunk-item {
  aspect-ratio: 1;
  border-radius: 4px;
  transition: all 0.2s;
}

.chunk-pending {
  background: #e8e8e8;
}

.chunk-done {
  background: #67c23a;
}

.chunk-uploading {
  background: #409eff;
  animation: pulse 1s ease-in-out infinite;
}

.chunk-retrying {
  background: #e6a23c;
  animation: pulse 0.6s ease-in-out infinite;
}

.chunk-error {
  background: #f56c6c;
}

@keyframes pulse {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

.log-section {
  margin-bottom: 20px;
  border: 1px solid #e4e7ed;
  border-radius: 8px;
  overflow: hidden;
}

.log-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 14px;
  background: #f5f7fa;
  font-size: 13px;
  font-weight: 500;
  color: #606266;
  border-bottom: 1px solid #e4e7ed;
}

.btn-clear-log {
  background: none;
  border: none;
  color: #909399;
  font-size: 12px;
  cursor: pointer;
  padding: 2px 8px;
  border-radius: 4px;
  transition: all 0.2s;
}

.btn-clear-log:hover {
  background: #e4e7ed;
  color: #606266;
}

.log-container {
  max-height: 200px;
  overflow-y: auto;
  background: #1e1e1e;
  padding: 10px 14px;
  font-family: 'SF Mono', Monaco, monospace;
  font-size: 12px;
  line-height: 1.6;
}

.log-entry {
  display: flex;
  gap: 8px;
}

.log-time {
  color: #888;
  flex-shrink: 0;
}

.log-info .log-msg {
  color: #d4d4d4;
}

.log-success .log-msg {
  color: #67c23a;
}

.log-warning .log-msg {
  color: #e6a23c;
}

.log-error .log-msg {
  color: #f56c6c;
}

.error-message {
  padding: 12px 16px;
  background: #fef0f0;
  color: #f56c6c;
  border-radius: 8px;
  font-size: 14px;
  margin-bottom: 16px;
  border: 1px solid #fde2e2;
}

.success-message {
  padding: 12px 16px;
  background: #f0f9eb;
  color: #67c23a;
  border-radius: 8px;
  font-size: 14px;
  margin-bottom: 16px;
  border: 1px solid #e1f3d8;
  display: flex;
  align-items: center;
  gap: 12px;
}

.file-link {
  color: #409eff;
  text-decoration: underline;
  margin-left: auto;
  font-size: 13px;
}

.file-link:hover {
  color: #66b1ff;
}

.controls {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.concurrency-control {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.concurrency-control label {
  font-size: 14px;
  color: #555;
  font-weight: 500;
}

.concurrency-buttons {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.concurrency-btn {
  width: 36px;
  height: 36px;
  border: 1px solid #dcdfe6;
  background: #fff;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  color: #606266;
  transition: all 0.2s;
}

.concurrency-btn:hover {
  border-color: #409eff;
  color: #409eff;
}

.concurrency-btn.active {
  background: #409eff;
  border-color: #409eff;
  color: #fff;
}

.action-buttons {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.btn {
  padding: 10px 24px;
  border-radius: 8px;
  border: none;
  font-size: 15px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
  flex: 1;
  min-width: 120px;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background: linear-gradient(135deg, #409eff, #2b85e4);
  color: #fff;
}

.btn-primary:hover:not(:disabled) {
  background: linear-gradient(135deg, #66b1ff, #409eff);
}

.btn-warning {
  background: linear-gradient(135deg, #e6a23c, #d4943a);
  color: #fff;
}

.btn-warning:hover:not(:disabled) {
  background: linear-gradient(135deg, #ebb563, #e6a23c);
}

.btn-danger {
  background: linear-gradient(135deg, #f56c6c, #e05656);
  color: #fff;
}

.btn-danger:hover:not(:disabled) {
  background: linear-gradient(135deg, #f78989, #f56c6c);
}

.btn-secondary {
  background: linear-gradient(135deg, #909399, #606266);
  color: #fff;
}

.btn-secondary:hover:not(:disabled) {
  background: linear-gradient(135deg, #a6a9ad, #909399);
}
</style>
