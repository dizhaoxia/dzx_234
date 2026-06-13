import { ref } from 'vue'
import HashWorker from '@/workers/hashWorker.ts?worker'

const CHUNK_SIZE = 2 * 1024 * 1024

interface WorkerProgressMsg {
  type: 'progress'
  progress: number
}

interface WorkerResultMsg {
  type: 'result'
  hash: string
}

interface WorkerErrorMsg {
  type: 'error'
  error: string
}

type WorkerMessage = WorkerProgressMsg | WorkerResultMsg | WorkerErrorMsg

export function useFileHash() {
  const hashProgress = ref(0)
  const fileHash = ref('')
  const isCalculating = ref(false)
  let worker: Worker | null = null

  function terminateWorker() {
    if (worker) {
      worker.terminate()
      worker = null
    }
  }

  async function calculateHash(file: File): Promise<string> {
    isCalculating.value = true
    hashProgress.value = 0
    fileHash.value = ''
    terminateWorker()

    return new Promise((resolve, reject) => {
      worker = new HashWorker()

      worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
        const msg = e.data
        if (msg.type === 'progress') {
          hashProgress.value = msg.progress
        } else if (msg.type === 'result') {
          fileHash.value = msg.hash
          isCalculating.value = false
          terminateWorker()
          resolve(msg.hash)
        } else if (msg.type === 'error') {
          isCalculating.value = false
          terminateWorker()
          reject(new Error(msg.error))
        }
      }

      worker.onerror = (err) => {
        isCalculating.value = false
        terminateWorker()
        reject(new Error(err.message || 'Worker error'))
      }

      worker.postMessage({
        type: 'calculate',
        file,
        chunkSize: CHUNK_SIZE,
      })
    })
  }

  function cancelHash() {
    terminateWorker()
    isCalculating.value = false
  }

  return {
    hashProgress,
    fileHash,
    isCalculating,
    calculateHash,
    cancelHash,
  }
}
