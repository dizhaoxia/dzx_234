import { ref } from 'vue'

export function useFileHash() {
  const hashProgress = ref(0)
  const fileHash = ref('')
  const isCalculating = ref(false)

  async function calculateHash(file: File): Promise<string> {
    isCalculating.value = true
    hashProgress.value = 0
    fileHash.value = ''

    return new Promise((resolve, reject) => {
      const worker = new Worker(
        new URL('../workers/hash.worker.ts', import.meta.url),
        { type: 'module' }
      )

      worker.onmessage = (e: MessageEvent) => {
        const { type, progress, hash, error } = e.data
        if (type === 'progress') {
          hashProgress.value = progress
        } else if (type === 'done') {
          fileHash.value = hash
          isCalculating.value = false
          worker.terminate()
          resolve(hash)
        } else if (type === 'error') {
          isCalculating.value = false
          worker.terminate()
          reject(new Error(error))
        }
      }

      worker.onerror = (err) => {
        isCalculating.value = false
        worker.terminate()
        reject(new Error(err.message || 'Worker error'))
      }

      worker.postMessage({ file })
    })
  }

  return {
    hashProgress,
    fileHash,
    isCalculating,
    calculateHash,
  }
}
