import { ref } from 'vue'

export interface MockChunkStore {
  [fileHash: string]: {
    chunks: Map<number, Blob>
    fileName: string
    totalChunks?: number
    merged?: boolean
    mergedUrl?: string
  }
}

const chunkStore = new Map<string, {
  chunks: Map<number, Blob>
  fileName: string
  totalChunks?: number
  merged?: boolean
  mergedUrl?: string
}>()

const MOCK_DELAY_MIN = 200
const MOCK_DELAY_MAX = 800
const MOCK_FAILURE_RATE = 0.05

export function useMockApi() {
  const mockEnabled = ref(true)

  function randomDelay(): Promise<void> {
    const delay = Math.random() * (MOCK_DELAY_MAX - MOCK_DELAY_MIN) + MOCK_DELAY_MIN
    return new Promise((resolve) => setTimeout(resolve, delay))
  }

  function maybeFail(): boolean {
    return Math.random() < MOCK_FAILURE_RATE
  }

  async function checkFileExists(fileHash: string): Promise<{ exists: boolean; url?: string }> {
    await randomDelay()
    const entry = chunkStore.get(fileHash)
    if (entry && entry.merged && entry.mergedUrl) {
      return { exists: true, url: entry.mergedUrl }
    }
    return { exists: false }
  }

  async function getUploadedChunks(fileHash: string): Promise<number[]> {
    await randomDelay()
    const entry = chunkStore.get(fileHash)
    if (!entry) return []
    return Array.from(entry.chunks.keys()).sort((a, b) => a - b)
  }

  async function uploadChunk(
    chunk: Blob,
    index: number,
    fileHash: string,
    fileName: string,
  ): Promise<{ success: boolean; error?: string }> {
    await randomDelay()

    if (maybeFail()) {
      return { success: false, error: `Mock random failure on chunk ${index}` }
    }

    if (!chunkStore.has(fileHash)) {
      chunkStore.set(fileHash, {
        chunks: new Map(),
        fileName,
      })
    }

    const entry = chunkStore.get(fileHash)!
    entry.chunks.set(index, chunk)
    entry.fileName = fileName

    return { success: true }
  }

  async function mergeChunks(
    fileHash: string,
    fileName: string,
    totalCount: number,
  ): Promise<{ success: boolean; url?: string; error?: string }> {
    await randomDelay()

    const entry = chunkStore.get(fileHash)
    if (!entry) {
      return { success: false, error: 'File not found' }
    }

    for (let i = 0; i < totalCount; i++) {
      if (!entry.chunks.has(i)) {
        return { success: false, error: `Missing chunk ${i}` }
      }
    }

    entry.totalChunks = totalCount
    entry.merged = true
    entry.mergedUrl = `/mock-uploads/${fileHash}/${fileName}`

    return {
      success: true,
      url: entry.mergedUrl,
    }
  }

  function clearMockStore(): void {
    chunkStore.clear()
  }

  return {
    mockEnabled,
    checkFileExists,
    getUploadedChunks,
    uploadChunk,
    mergeChunks,
    clearMockStore,
  }
}
