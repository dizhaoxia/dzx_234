import SparkMD5 from 'spark-md5'

interface HashWorkerMessage {
  type: 'calculate'
  file: File
  chunkSize: number
}

interface HashProgressMessage {
  type: 'progress'
  progress: number
}

interface HashResultMessage {
  type: 'result'
  hash: string
}

interface HashErrorMessage {
  type: 'error'
  error: string
}

type PostMessageType = HashProgressMessage | HashResultMessage | HashErrorMessage

self.onmessage = async (e: MessageEvent<HashWorkerMessage>) => {
  const { file, chunkSize } = e.data

  try {
    const chunks = Math.ceil(file.size / chunkSize)
    let currentChunk = 0
    const spark = new SparkMD5.ArrayBuffer()
    const reader = new FileReader()

    reader.onload = (ev: ProgressEvent<FileReader>) => {
      if (ev.target?.result) {
        spark.append(ev.target.result as ArrayBuffer)
      }
      currentChunk++
      const progress = Math.round((currentChunk / chunks) * 100)
      self.postMessage({ type: 'progress', progress } as PostMessageType)

      if (currentChunk < chunks) {
        loadNext()
      } else {
        const hash = spark.end()
        self.postMessage({ type: 'result', hash } as PostMessageType)
      }
    }

    reader.onerror = () => {
      self.postMessage({ type: 'error', error: 'File reading error' } as PostMessageType)
    }

    function loadNext() {
      const start = currentChunk * chunkSize
      const end = Math.min(start + chunkSize, file.size)
      reader.readAsArrayBuffer(file.slice(start, end))
    }

    loadNext()
  } catch (err) {
    self.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : 'Unknown error',
    } as PostMessageType)
  }
}
