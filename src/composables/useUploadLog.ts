import { ref } from 'vue'

export type LogLevel = 'info' | 'success' | 'warning' | 'error'

export interface LogEntry {
  id: number
  time: string
  level: LogLevel
  message: string
}

let logIdCounter = 0

export function useUploadLog() {
  const logs = ref<LogEntry[]>([])

  function addLog(level: LogLevel, message: string) {
    const now = new Date()
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
    logs.value.push({
      id: ++logIdCounter,
      time,
      level,
      message,
    })
  }

  function clearLogs() {
    logs.value = []
  }

  return {
    logs,
    addLog,
    clearLogs,
  }
}
