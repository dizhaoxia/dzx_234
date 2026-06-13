import SparkMD5 from 'spark-md5'

const CHUNK_SIZE = 2 * 1024 * 1024

self.onmessage = function (e: MessageEvent<{ file: File }>) {
  const { file } = e.data
  const chunks = Math.ceil(file.size / CHUNK_SIZE)
  let currentChunk = 0
  const spark = new SparkMD5.ArrayBuffer()
  const reader = new FileReader()

  reader.onload = (ev) => {
    if (ev.target?.result) {
      spark.append(ev.target.result as ArrayBuffer)
    }
    currentChunk++
    const progress = Math.round((currentChunk / chunks) * 100)
    self.postMessage({ type: 'progress', progress })

    if (currentChunk < chunks) {
      loadNext()
    } else {
      const hash = spark.end()
      self.postMessage({ type: 'done', hash })
    }
  }

  reader.onerror = () => {
    self.postMessage({ type: 'error', error: 'File reading error' })
  }

  function loadNext() {
    const start = currentChunk * CHUNK_SIZE
    const end = Math.min(start + CHUNK_SIZE, file.size)
    reader.readAsArrayBuffer(file.slice(start, end))
  }

  loadNext()
}
