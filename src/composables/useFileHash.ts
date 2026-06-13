import { ref } from 'vue'
import SparkMD5 from 'spark-md5'

const CHUNK_SIZE = 2 * 1024 * 1024

export function useFileHash() {
  const hashProgress = ref(0)
  const fileHash = ref('')
  const isCalculating = ref(false)

  async function calculateHash(file: File): Promise<string> {
    isCalculating.value = true
    hashProgress.value = 0
    fileHash.value = ''

    return new Promise((resolve, reject) => {
      const chunks = Math.ceil(file.size / CHUNK_SIZE)
      let currentChunk = 0
      const spark = new SparkMD5.ArrayBuffer()
      const reader = new FileReader()

      reader.onload = (e) => {
        if (e.target?.result) {
          spark.append(e.target.result as ArrayBuffer)
        }
        currentChunk++
        hashProgress.value = Math.round((currentChunk / chunks) * 100)

        if (currentChunk < chunks) {
          loadNext()
        } else {
          const hash = spark.end()
          fileHash.value = hash
          isCalculating.value = false
          resolve(hash)
        }
      }

      reader.onerror = () => {
        isCalculating.value = false
        reject(new Error('File reading error'))
      }

      function loadNext() {
        const start = currentChunk * CHUNK_SIZE
        const end = Math.min(start + CHUNK_SIZE, file.size)
        reader.readAsArrayBuffer(file.slice(start, end))
      }

      loadNext()
    })
  }

  return {
    hashProgress,
    fileHash,
    isCalculating,
    calculateHash,
  }
}
