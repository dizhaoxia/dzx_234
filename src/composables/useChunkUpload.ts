import { ref, computed } from 'vue'
import { mockApi } from '@/mock/uploadApi'
import type { LogLevel } from '@/composables/useUploadLog'

const CHUNK_SIZE = 5 * 1024 * 1024
const MAX_RETRY = 3
const RETRY_DELAYS = [1000, 2000, 4000]

type ChunkStatusType = 'pending' | 'uploading' | 'done' | 'error' | 'retrying'

interface ChunkStatus {
  index: number
  status: ChunkStatusType
  retryCount: number
}

const STORAGE_KEY_PREFIX = 'chunk_upload_'

function getStorageKey(fileHash: string): string {
  return `${STORAGE_KEY_PREFIX}${fileHash}`
}

function saveUploadedChunks(fileHash: string, uploadedIndices: number[]): void {
  try {
    localStorage.setItem(
      getStorageKey(fileHash),
      JSON.stringify({ fileHash, uploadedChunks: uploadedIndices })
    )
  } catch {}
}

function loadUploadedChunks(fileHash: string): number[] {
  try {
    const raw = localStorage.getItem(getStorageKey(fileHash))
    if (!raw) return []
    const data = JSON.parse(raw)
    return data.uploadedChunks || []
  } catch {
    return []
  }
}

function removeStorage(fileHash: string): void {
  try {
    localStorage.removeItem(getStorageKey(fileHash))
  } catch {}
}

export function useChunkUpload(addLog: (level: LogLevel, message: string) => void) {
  const uploadProgress = ref(0)
  const isUploading = ref(false)
  const isPaused = ref(false)
  const chunkStatuses = ref<ChunkStatus[]>([])
  const totalChunks = ref(0)
  const uploadedCount = ref(0)
  const useMock = ref(true)

  let abortControllers: AbortController[] = []
  let pendingQueue: number[] = []
  let activeCount = 0
  let maxConcurrency = 3
  let currentFile: File | null = null
  let currentFileHash = ''
  let currentChunks: Blob[] = []
  let resolveUpload: (() => void) | null = null
  let rejectUpload: ((err: Error) => void) | null = null
  let isCancelled = false

  const progressText = computed(() => {
    return `${uploadedCount.value} / ${totalChunks.value}`
  })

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
      status: (uploaded.includes(i) ? 'done' : 'pending') as ChunkStatusType,
      retryCount: 0,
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

  function getUploadedIndices(): number[] {
    return chunkStatuses.value
      .filter((c) => c.status === 'done')
      .map((c) => c.index)
  }

  async function checkFileExists(fileHash: string): Promise<{ exists: boolean; url?: string }> {
    if (useMock.value) {
      return mockApi.checkFileExists(fileHash)
    }
    const res = await fetch('/api/upload/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileHash }),
    })
    return res.json()
  }

  async function getUploadedChunks(fileHash: string): Promise<number[]> {
    if (useMock.value) {
      return mockApi.getUploadedChunks(fileHash)
    }
    const res = await fetch(`/api/upload/uploaded?fileHash=${fileHash}`)
    const data = await res.json()
    return data.uploadedChunks || []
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

  async function uploadSingleChunk(
    chunk: Blob,
    index: number,
    fileHash: string,
    fileName: string,
    totalCount: number,
    signal?: AbortSignal
  ): Promise<void> {
    if (useMock.value) {
      const result = await mockApi.uploadChunk(fileHash, index, chunk, fileName, totalCount)
      if (!result.success) {
        throw new Error(result.error || `Chunk ${index} upload failed`)
      }
      return
    }

    const formData = new FormData()
    formData.append('chunk', chunk)
    formData.append('fileName', fileName)
    formData.append('totalChunks', String(totalCount))

    const url = `/api/upload/chunk?fileHash=${encodeURIComponent(fileHash)}&chunkIndex=${index}`
    const res = await fetch(url, {
      method: 'POST',
      body: formData,
      signal,
    })

    if (!res.ok) {
      const data = await parseResponse(res)
      throw new Error(data.error || `HTTP ${res.status}`)
    }

    const data = await parseResponse(res)
    if (!data.success) {
      throw new Error(data.error || `Chunk ${index} upload failed`)
    }
  }

  async function uploadChunkWithRetry(
    chunk: Blob,
    index: number,
    fileHash: string,
    fileName: string,
    totalCount: number,
    abortController: AbortController
  ): Promise<void> {
    const chunkStatus = chunkStatuses.value.find((c) => c.index === index)
    let lastError: Error | null = null

    for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
      if (isCancelled || abortController.signal.aborted) {
        if (chunkStatus) chunkStatus.status = 'pending'
        throw new DOMException('Aborted', 'AbortError')
      }

      if (attempt > 0) {
        if (chunkStatus) {
          chunkStatus.status = 'retrying'
          chunkStatus.retryCount = attempt
        }
        const delayMs = RETRY_DELAYS[Math.min(attempt - 1, RETRY_DELAYS.length - 1)]
        addLog('warning', `分片 ${index} 第 ${attempt} 次重试，${delayMs}ms 后执行`)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs)
          abortController.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            resolve()
          }, { once: true })
        })
        if (abortController.signal.aborted) {
          if (chunkStatus) chunkStatus.status = 'pending'
          throw new DOMException('Aborted', 'AbortError')
        }
      }

      if (chunkStatus) chunkStatus.status = 'uploading'

      try {
        await uploadSingleChunk(chunk, index, fileHash, fileName, totalCount, abortController.signal)
        if (chunkStatus) chunkStatus.status = 'done'
        uploadedCount.value++
        updateProgress()
        saveUploadedChunks(fileHash, getUploadedIndices())
        return
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (chunkStatus) chunkStatus.status = 'pending'
          throw err
        }
        lastError = err instanceof Error ? err : new Error(String(err))
        if (attempt < MAX_RETRY) {
          addLog('warning', `分片 ${index} 上传失败: ${lastError.message}`)
        }
      }
    }

    if (chunkStatus) chunkStatus.status = 'error'
    addLog('error', `分片 ${index} 上传失败，已达最大重试次数 (${MAX_RETRY})`)
    throw lastError || new Error(`Chunk ${index} failed after ${MAX_RETRY} retries`)
  }

  function processQueue(): void {
    if (isPaused.value || isCancelled) return
    if (pendingQueue.length === 0 && activeCount === 0) {
      if (resolveUpload) resolveUpload()
      return
    }

    while (activeCount < maxConcurrency && pendingQueue.length > 0 && !isPaused.value && !isCancelled) {
      const index = pendingQueue.shift()!
      activeCount++

      const controller = new AbortController()
      abortControllers.push(controller)

      uploadChunkWithRetry(
        currentChunks[index], index, currentFileHash, currentFile!.name, totalChunks.value, controller
      )
        .then(() => {
          activeCount--
          abortControllers = abortControllers.filter((c) => c !== controller)
          processQueue()
        })
        .catch((err) => {
          activeCount--
          abortControllers = abortControllers.filter((c) => c !== controller)
          if (err instanceof DOMException && err.name === 'AbortError') {
            if (!isPaused.value && !isCancelled) processQueue()
            return
          }
          if (!isPaused.value && !isCancelled) {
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
    isCancelled = false
    abortControllers = []
    activeCount = 0

    const storedChunks = loadUploadedChunks(fileHash)
    const serverUploaded = await getUploadedChunks(fileHash)
    const uploaded = [...new Set([...storedChunks, ...serverUploaded])]

    if (uploaded.length > 0) {
      addLog('info', `断点恢复：发现 ${uploaded.length} 个已上传分片`)
    }

    currentChunks = createChunks(file)
    const count = currentChunks.length
    initChunkStatuses(count, uploaded)

    pendingQueue = []
    for (let i = 0; i < count; i++) {
      if (!uploaded.includes(i)) {
        pendingQueue.push(i)
      }
    }

    addLog('info', `开始上传：共 ${count} 个分片，待上传 ${pendingQueue.length} 个，并发数 ${maxConcurrency}`)

    if (pendingQueue.length === 0) {
      addLog('success', '所有分片已上传完毕')
      isUploading.value = false
      return
    }

    return new Promise<void>((resolve, reject) => {
      resolveUpload = resolve
      rejectUpload = reject
      processQueue()
    })
  }

  function pauseUpload(): void {
    isPaused.value = true
    abortControllers.forEach((c) => c.abort())
    abortControllers = []
    chunkStatuses.value.forEach((c) => {
      if (c.status === 'uploading' || c.status === 'retrying') c.status = 'pending'
    })
    addLog('warning', '上传已暂停，活跃请求已中止')
  }

  async function resumeUpload(): Promise<void> {
    if (!currentFile || !currentFileHash) return

    isPaused.value = false
    isCancelled = false
    abortControllers = []
    activeCount = 0

    if (currentChunks.length === 0) {
      currentChunks = createChunks(currentFile)
    }

    const serverUploaded = await getUploadedChunks(currentFileHash)
    const storedChunks = loadUploadedChunks(currentFileHash)
    const uploaded = [...new Set([...storedChunks, ...serverUploaded])]

    initChunkStatuses(totalChunks.value, uploaded)

    pendingQueue = []
    for (let i = 0; i < totalChunks.value; i++) {
      if (!uploaded.includes(i)) {
        pendingQueue.push(i)
      }
    }

    addLog('info', `恢复上传：待上传 ${pendingQueue.length} 个分片`)

    if (pendingQueue.length === 0) {
      isUploading.value = false
      return
    }

    return new Promise<void>((resolve, reject) => {
      resolveUpload = resolve
      rejectUpload = reject
      processQueue()
    })
  }

  async function mergeChunks(fileHash: string, fileName: string, totalCount: number): Promise<{ success: boolean; url?: string }> {
    addLog('info', `请求合并 ${totalCount} 个分片...`)
    let result: { success: boolean; url?: string }
    if (useMock.value) {
      result = await mockApi.mergeChunks(fileHash, fileName, totalCount)
    } else {
      const res = await fetch('/api/upload/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileHash, fileName, totalChunks: totalCount }),
      })
      result = await res.json()
    }
    isUploading.value = false
    if (result.success) {
      removeStorage(fileHash)
      addLog('success', '文件合并成功！')
    } else {
      addLog('error', '文件合并失败')
    }
    return result
  }

  function reset(): void {
    uploadProgress.value = 0
    isUploading.value = false
    isPaused.value = false
    isCancelled = true
    chunkStatuses.value = []
    totalChunks.value = 0
    uploadedCount.value = 0
    abortControllers = []
    pendingQueue = []
    activeCount = 0
    currentFile = null
    currentFileHash = ''
    currentChunks = []
    resolveUpload = null
    rejectUpload = null
  }

  function retryAll(): void {
    const failedChunks = chunkStatuses.value.filter(
      (c) => c.status === 'error'
    )
    if (failedChunks.length === 0) return

    failedChunks.forEach((c) => {
      c.status = 'pending'
      c.retryCount = 0
    })

    pendingQueue = failedChunks.map((c) => c.index)
    isPaused.value = false
    isCancelled = false
    abortControllers = []
    activeCount = 0

    addLog('info', `重新上传 ${failedChunks.length} 个失败分片`)

    new Promise<void>((resolve, reject) => {
      resolveUpload = resolve
      rejectUpload = reject
      processQueue()
    })
  }

  return {
    uploadProgress,
    isUploading,
    isPaused,
    chunkStatuses,
    totalChunks,
    uploadedCount,
    progressText,
    useMock,
    startUpload,
    pauseUpload,
    resumeUpload,
    mergeChunks,
    checkFileExists,
    reset,
    retryAll,
  }
}
