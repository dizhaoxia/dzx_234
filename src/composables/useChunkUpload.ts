import { ref, computed } from 'vue'
import { useMockApi } from '@/composables/useMockApi'

const CHUNK_SIZE = 5 * 1024 * 1024
const MAX_RETRIES = 3
const STORAGE_KEY = 'chunk_upload_state'

export type ChunkState = 'pending' | 'uploading' | 'done' | 'error' | 'retrying'

export interface ChunkStatus {
  index: number
  status: ChunkState
  retries: number
  error?: string
}

export interface LogEntry {
  id: number
  timestamp: string
  type: 'info' | 'success' | 'warning' | 'error'
  message: string
}

interface PersistedState {
  fileHash: string
  fileName: string
  fileSize: number
  uploadedChunks: number[]
  totalChunks: number
  savedAt: number
}

export function useChunkUpload() {
  const { checkFileExists: mockCheckFileExists, getUploadedChunks: mockGetUploadedChunks, uploadChunk: mockUploadChunk, mergeChunks: mockMergeChunks } = useMockApi()

  const uploadProgress = ref(0)
  const isUploading = ref(false)
  const isPaused = ref(false)
  const chunkStatuses = ref<ChunkStatus[]>([])
  const totalChunks = ref(0)
  const uploadedCount = ref(0)
  const uploadedChunksFromServer = ref<number[]>([])
  const logs = ref<LogEntry[]>([])
  const useMockApiFlag = ref(true)

  let logIdCounter = 0
  let abortControllers = new Map<number, AbortController>()
  let pendingQueue: number[] = []
  let activeCount = 0
  let maxConcurrency = 3
  let currentFile: File | null = null
  let currentFileHash = ''
  let currentChunks: Blob[] = []
  let resolveUpload: (() => void) | null = null
  let rejectUpload: ((err: Error) => void) | null = null
  let isShuttingDown = false

  const progressText = computed(() => {
    return `${uploadedCount.value} / ${totalChunks.value}`
  })

  function addLog(type: LogEntry['type'], message: string) {
    logs.value.push({
      id: logIdCounter++,
      timestamp: new Date().toLocaleTimeString(),
      type,
      message,
    })
    if (logs.value.length > 200) {
      logs.value = logs.value.slice(-100)
    }
  }

  function createChunks(file: File): Blob[] {
    const chunks: Blob[] = []
    const count = Math.ceil(file.size / CHUNK_SIZE)
    for (let i = 0; i < count; i++) {
      const start = i * CHUNK_SIZE
      const end = Math.min(start + CHUNK_SIZE, file.size)
      chunks.push(file.slice(start, end))
    }
    return chunks
  }

  function initChunkStatuses(count: number, uploaded: number[]) {
    totalChunks.value = count
    uploadedCount.value = uploaded.length
    chunkStatuses.value = Array.from({ length: count }, (_, i) => ({
      index: i,
      status: uploaded.includes(i) ? 'done' as const : 'pending' as const,
      retries: 0,
    }))
    updateProgress()
  }

  function updateProgress() {
    if (totalChunks.value === 0) {
      uploadProgress.value = 0
      return
    }
    uploadProgress.value = Math.round(
      (uploadedCount.value / totalChunks.value) * 100
    )
  }

  function saveToLocalStorage() {
    if (!currentFile || !currentFileHash) return
    const done = chunkStatuses.value
      .filter((c) => c.status === 'done')
      .map((c) => c.index)
    const state: PersistedState = {
      fileHash: currentFileHash,
      fileName: currentFile.name,
      fileSize: currentFile.size,
      uploadedChunks: done,
      totalChunks: totalChunks.value,
      savedAt: Date.now(),
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch (e) {
      addLog('warning', '无法保存进度到 LocalStorage')
    }
  }

  function loadFromLocalStorage(): PersistedState | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return null
      return JSON.parse(raw) as PersistedState
    } catch {
      return null
    }
  }

  function clearLocalStorage() {
    localStorage.removeItem(STORAGE_KEY)
  }

  function canResumeFromStorage(file: File, fileHash: string): PersistedState | null {
    const saved = loadFromLocalStorage()
    if (!saved) return null
    if (saved.fileHash === fileHash && saved.fileName === file.name && saved.fileSize === file.size) {
      return saved
    }
    return null
  }

  async function parseResponse(res: Response): Promise<any> {
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      return res.json()
    }
    const text = await res.text()
    try {
      return JSON.parse(text)
    } catch {
      return { success: false, error: text || `HTTP ${res.status}` }
    }
  }

  async function checkFileExists(fileHash: string): Promise<{ exists: boolean; url?: string }> {
    addLog('info', `检查文件是否已存在 (hash: ${fileHash.substring(0, 8)}...)`)
    if (useMockApiFlag.value) {
      const result = await mockCheckFileExists(fileHash)
      if (result.exists) {
        addLog('success', '秒传命中！文件已存在服务器')
      } else {
        addLog('info', '文件不存在，开始正常上传')
      }
      return result
    }
    const res = await fetch('/api/upload/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileHash }),
    })
    return res.json()
  }

  async function getUploadedChunks(fileHash: string): Promise<number[]> {
    if (useMockApiFlag.value) {
      return mockGetUploadedChunks(fileHash)
    }
    const res = await fetch(`/api/upload/uploaded?fileHash=${fileHash}`)
    const data = await res.json()
    return data.uploadedChunks || []
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  async function uploadChunkWithRetry(
    chunk: Blob,
    index: number,
    fileHash: string,
    fileName: string,
    totalCount: number
  ): Promise<void> {
    const chunkStatus = chunkStatuses.value.find((c) => c.index === index)
    if (!chunkStatus) return

    let lastError: Error | null = null

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (isPaused.value || isShuttingDown) {
        chunkStatus.status = 'pending'
        throw new DOMException('Aborted', 'AbortError')
      }

      if (attempt > 0) {
        chunkStatus.status = 'retrying'
        chunkStatus.retries = attempt
        const backoff = Math.pow(2, attempt - 1) * 1000
        addLog('warning', `分片 ${index} 第 ${attempt} 次重试，等待 ${backoff}ms...`)
        await sleep(backoff)
        if (isPaused.value || isShuttingDown) {
          chunkStatus.status = 'pending'
          throw new DOMException('Aborted', 'AbortError')
        }
      }

      chunkStatus.status = 'uploading'
      const controller = new AbortController()
      abortControllers.set(index, controller)

      try {
        let success: boolean
        let errorMsg: string | undefined

        if (useMockApiFlag.value) {
          const result = await mockUploadChunk(chunk, index, fileHash, fileName)
          success = result.success
          errorMsg = result.error
        } else {
          const formData = new FormData()
          formData.append('chunk', chunk)
          formData.append('fileName', fileName)
          formData.append('totalChunks', String(totalCount))

          const url = `/api/upload/chunk?fileHash=${encodeURIComponent(fileHash)}&chunkIndex=${index}`
          const res = await fetch(url, {
            method: 'POST',
            body: formData,
            signal: controller.signal,
          })

          if (!res.ok) {
            const data = await parseResponse(res)
            throw new Error(data.error || `HTTP ${res.status}`)
          }

          const data = await parseResponse(res)
          success = data.success
          errorMsg = data.error
        }

        if (success) {
          chunkStatus.status = 'done'
          chunkStatus.error = undefined
          uploadedCount.value++
          updateProgress()
          saveToLocalStorage()
          if (attempt > 0) {
            addLog('success', `分片 ${index} 重试成功（第 ${attempt} 次）`)
          }
          return
        } else {
          throw new Error(errorMsg || `Chunk ${index} upload failed`)
        }
      } catch (err: unknown) {
        abortControllers.delete(index)
        if (err instanceof DOMException && err.name === 'AbortError') {
          chunkStatus.status = 'pending'
          throw err
        }
        lastError = err instanceof Error ? err : new Error(String(err))
        chunkStatus.error = lastError.message
        if (attempt === MAX_RETRIES) {
          chunkStatus.status = 'error'
          addLog('error', `分片 ${index} 上传失败，已达最大重试次数 (${MAX_RETRIES}次): ${lastError.message}`)
          throw lastError
        }
      }
    }

    if (lastError) throw lastError
  }

  function processQueue(): void {
    if (isShuttingDown) return
    if (isPaused.value) return
    if (pendingQueue.length === 0 && activeCount === 0) {
      if (resolveUpload) resolveUpload()
      return
    }

    while (activeCount < maxConcurrency && pendingQueue.length > 0 && !isPaused.value && !isShuttingDown) {
      const index = pendingQueue.shift()!
      activeCount++

      uploadChunkWithRetry(currentChunks[index], index, currentFileHash, currentFile!.name, totalChunks.value)
        .then(() => {
          activeCount--
          processQueue()
        })
        .catch((err) => {
          activeCount--
          if (err instanceof DOMException && err.name === 'AbortError') {
            if (!pendingQueue.includes(index)) {
              pendingQueue.unshift(index)
            }
          }
          if (!isPaused.value && !isShuttingDown) {
            processQueue()
          }
        })
    }
  }

  async function startUpload(
    file: File,
    fileHash: string,
    concurrency: number = 3
  ): Promise<void> {
    currentFile = file
    currentFileHash = fileHash
    maxConcurrency = Math.min(Math.max(concurrency, 1), 6)
    isUploading.value = true
    isPaused.value = false
    isShuttingDown = false
    abortControllers = new Map()
    activeCount = 0

    addLog('info', `开始上传: ${file.name}`)
    addLog('info', `并发数: ${maxConcurrency}, 分片大小: ${(CHUNK_SIZE / 1024 / 1024).toFixed(0)}MB`)

    const resumeState = canResumeFromStorage(file, fileHash)
    let uploaded: number[]

    if (resumeState && resumeState.uploadedChunks.length > 0) {
      addLog('info', `检测到断点续传记录，已上传 ${resumeState.uploadedChunks.length} 个分片`)
      uploaded = resumeState.uploadedChunks
    } else {
      uploaded = await getUploadedChunks(fileHash)
      if (uploaded.length > 0) {
        addLog('info', `服务器已有 ${uploaded.length} 个分片，断点续传`)
      }
    }
    uploadedChunksFromServer.value = uploaded

    currentChunks = createChunks(file)
    const count = currentChunks.length
    initChunkStatuses(count, uploaded)

    pendingQueue = []
    for (let i = 0; i < count; i++) {
      if (!uploaded.includes(i)) {
        pendingQueue.push(i)
      }
    }

    if (pendingQueue.length === 0) {
      addLog('success', '所有分片已上传完成')
      isUploading.value = false
      clearLocalStorage()
      return
    }

    addLog('info', `待上传分片: ${pendingQueue.length} 个`)

    return new Promise<void>((resolve, reject) => {
      resolveUpload = resolve
      rejectUpload = reject
      processQueue()
    })
  }

  function pauseUpload(): void {
    addLog('warning', '用户暂停上传，中止所有活跃请求...')
    isPaused.value = true
    isShuttingDown = true
    abortControllers.forEach((c) => c.abort())
    abortControllers.clear()
    chunkStatuses.value.forEach((c) => {
      if (c.status === 'uploading' || c.status === 'retrying') c.status = 'pending'
    })
    saveToLocalStorage()
    addLog('info', `上传已暂停，进度已保存 (${uploadedCount.value}/${totalChunks.value})`)
  }

  async function resumeUpload(): Promise<void> {
    if (!currentFile || !currentFileHash) return

    addLog('info', '继续上传...')
    isPaused.value = false
    isShuttingDown = false
    abortControllers = new Map()
    activeCount = 0

    if (currentChunks.length === 0) {
      currentChunks = createChunks(currentFile)
    }

    const uploaded = await getUploadedChunks(currentFileHash)
    uploadedChunksFromServer.value = uploaded
    initChunkStatuses(totalChunks.value, uploaded)

    pendingQueue = []
    for (let i = 0; i < totalChunks.value; i++) {
      const cs = chunkStatuses.value.find((c) => c.index === i)
      if (cs && cs.status !== 'done') {
        pendingQueue.push(i)
      }
    }

    if (pendingQueue.length === 0) {
      addLog('success', '所有分片已上传完成')
      isUploading.value = false
      clearLocalStorage()
      return
    }

    return new Promise<void>((resolve, reject) => {
      resolveUpload = resolve
      rejectUpload = reject
      processQueue()
    })
  }

  async function mergeChunks(fileHash: string, fileName: string, totalCount: number): Promise<{ success: boolean; url?: string }> {
    addLog('info', `请求合并分片 (共 ${totalCount} 个)`)
    isUploading.value = false
    if (useMockApiFlag.value) {
      const result = await mockMergeChunks(fileHash, fileName, totalCount)
      if (result.success) {
        addLog('success', `文件合并成功: ${result.url}`)
        clearLocalStorage()
      } else {
        addLog('error', `文件合并失败: ${result.error}`)
      }
      return result
    }
    const res = await fetch('/api/upload/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileHash, fileName, totalChunks: totalCount }),
    })
    clearLocalStorage()
    return res.json()
  }

  function reset(): void {
    isShuttingDown = true
    abortControllers.forEach((c) => c.abort())
    abortControllers.clear()
    uploadProgress.value = 0
    isUploading.value = false
    isPaused.value = false
    chunkStatuses.value = []
    totalChunks.value = 0
    uploadedCount.value = 0
    uploadedChunksFromServer.value = []
    pendingQueue = []
    activeCount = 0
    currentFile = null
    currentFileHash = ''
    currentChunks = []
    resolveUpload = null
    rejectUpload = null
    isShuttingDown = false
  }

  function resetLogs(): void {
    logs.value = []
    logIdCounter = 0
  }

  return {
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
    loadFromLocalStorage,
    addLog,
  }
}
