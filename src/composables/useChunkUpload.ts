import { ref, computed } from 'vue'

const CHUNK_SIZE = 5 * 1024 * 1024

interface ChunkStatus {
  index: number
  status: 'pending' | 'uploading' | 'done' | 'error'
}

export function useChunkUpload() {
  const uploadProgress = ref(0)
  const isUploading = ref(false)
  const isPaused = ref(false)
  const chunkStatuses = ref<ChunkStatus[]>([])
  const totalChunks = ref(0)
  const uploadedCount = ref(0)

  const uploadedChunksFromServer = ref<number[]>([])

  let abortControllers: AbortController[] = []
  let pendingQueue: number[] = []
  let activeCount = 0
  let maxConcurrency = 3
  let currentFile: File | null = null
  let currentFileHash = ''
  let currentChunks: Blob[] = []
  let resolveUpload: (() => void) | null = null
  let rejectUpload: ((err: Error) => void) | null = null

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
      status: uploaded.includes(i) ? 'done' as const : 'pending' as const,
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

  async function checkFileExists(fileHash: string): Promise<{ exists: boolean; url?: string }> {
    const res = await fetch('/api/upload/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileHash }),
    })
    return res.json()
  }

  async function getUploadedChunks(fileHash: string): Promise<number[]> {
    const res = await fetch(`/api/upload/uploaded?fileHash=${fileHash}`)
    const data = await res.json()
    return data.uploadedChunks || []
  }

  async function uploadChunk(
    chunk: Blob,
    index: number,
    fileHash: string,
    fileName: string,
    totalCount: number
  ): Promise<void> {
    const formData = new FormData()
    formData.append('chunk', chunk)
    formData.append('fileHash', fileHash)
    formData.append('chunkIndex', String(index))
    formData.append('fileName', fileName)
    formData.append('totalChunks', String(totalCount))

    const controller = new AbortController()
    abortControllers.push(controller)

    const chunkStatus = chunkStatuses.value.find((c) => c.index === index)
    if (chunkStatus) chunkStatus.status = 'uploading'

    try {
      const res = await fetch('/api/upload/chunk', {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      })
      const data = await res.json()
      if (data.success) {
        if (chunkStatus) chunkStatus.status = 'done'
        uploadedCount.value++
        updateProgress()
      } else {
        if (chunkStatus) chunkStatus.status = 'error'
        throw new Error(`Chunk ${index} upload failed`)
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (chunkStatus) chunkStatus.status = 'pending'
      } else {
        if (chunkStatus) chunkStatus.status = 'error'
      }
      throw err
    }
  }

  function processQueue(): void {
    if (isPaused.value) return
    if (pendingQueue.length === 0 && activeCount === 0) {
      if (resolveUpload) resolveUpload()
      return
    }

    while (activeCount < maxConcurrency && pendingQueue.length > 0 && !isPaused.value) {
      const index = pendingQueue.shift()!
      activeCount++

      uploadChunk(currentChunks[index], index, currentFileHash, currentFile!.name, totalChunks.value)
        .then(() => {
          activeCount--
          processQueue()
        })
        .catch(() => {
          activeCount--
          if (!isPaused.value) {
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
    abortControllers = []
    activeCount = 0

    const uploaded = await getUploadedChunks(fileHash)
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
      if (c.status === 'uploading') c.status = 'pending'
    })
  }

  async function resumeUpload(): Promise<void> {
    if (!currentFile || !currentFileHash) return

    isPaused.value = false
    abortControllers = []
    activeCount = 0

    if (currentChunks.length === 0) {
      currentChunks = createChunks(currentFile)
    }

    const uploaded = await getUploadedChunks(currentFileHash)
    uploadedChunksFromServer.value = uploaded
    initChunkStatuses(totalChunks.value, uploaded)

    pendingQueue = []
    for (let i = 0; i < totalChunks.value; i++) {
      if (!uploaded.includes(i)) {
        pendingQueue.push(i)
      }
    }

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
    const res = await fetch('/api/upload/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileHash, fileName, totalChunks: totalCount }),
    })
    isUploading.value = false
    return res.json()
  }

  function reset(): void {
    uploadProgress.value = 0
    isUploading.value = false
    isPaused.value = false
    chunkStatuses.value = []
    totalChunks.value = 0
    uploadedCount.value = 0
    uploadedChunksFromServer.value = []
    abortControllers = []
    pendingQueue = []
    activeCount = 0
    currentFile = null
    currentFileHash = ''
  }

  return {
    uploadProgress,
    isUploading,
    isPaused,
    chunkStatuses,
    totalChunks,
    uploadedCount,
    progressText,
    startUpload,
    pauseUpload,
    resumeUpload,
    mergeChunks,
    checkFileExists,
    reset,
  }
}
