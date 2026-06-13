const chunkStore = new Map<string, Set<number>>()
const fileStore = new Map<string, string>()

const SIMULATED_DELAY = 200
const FAILURE_RATE = 0.05

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function shouldSimulateFailure(): boolean {
  return Math.random() < FAILURE_RATE
}

export const mockApi = {
  async checkFileExists(fileHash: string): Promise<{ exists: boolean; url?: string }> {
    await delay(SIMULATED_DELAY)
    if (fileStore.has(fileHash)) {
      return { exists: true, url: fileStore.get(fileHash) }
    }
    return { exists: false }
  },

  async getUploadedChunks(fileHash: string): Promise<number[]> {
    await delay(SIMULATED_DELAY)
    const chunks = chunkStore.get(fileHash)
    if (!chunks) return []
    return Array.from(chunks).sort((a, b) => a - b)
  },

  async uploadChunk(
    fileHash: string,
    chunkIndex: number,
    _chunk: Blob,
    fileName: string,
    totalChunks: number
  ): Promise<{ success: boolean; error?: string }> {
    await delay(SIMULATED_DELAY + Math.random() * 300)

    if (shouldSimulateFailure()) {
      return { success: false, error: `Simulated failure for chunk ${chunkIndex}` }
    }

    if (!chunkStore.has(fileHash)) {
      chunkStore.set(fileHash, new Set())
    }
    chunkStore.get(fileHash)!.add(chunkIndex)

    const uploadedChunks = chunkStore.get(fileHash)!
    if (uploadedChunks.size === totalChunks) {
      const ext = fileName.includes('.') ? '.' + fileName.split('.').pop() : ''
      const url = `#/files/${fileHash}${ext}`
      fileStore.set(fileHash, url)
    }

    return { success: true }
  },

  async mergeChunks(
    fileHash: string,
    fileName: string,
    _totalChunks: number
  ): Promise<{ success: boolean; url?: string }> {
    await delay(SIMULATED_DELAY * 3)
    const ext = fileName.includes('.') ? '.' + fileName.split('.').pop() : ''
    const url = `#/files/${fileHash}${ext}`
    fileStore.set(fileHash, url)
    chunkStore.delete(fileHash)
    return { success: true, url }
  },

  reset() {
    chunkStore.clear()
    fileStore.clear()
  },
}
