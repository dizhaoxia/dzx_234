import { Router, type Request, type Response } from 'express'
import multer from 'multer'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const router = Router()

const UPLOAD_DIR = path.resolve(__dirname, '../../uploads')
const CHUNKS_DIR = path.join(UPLOAD_DIR, 'chunks')
const FILES_DIR = path.join(UPLOAD_DIR, 'files')

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true })
if (!fs.existsSync(CHUNKS_DIR)) fs.mkdirSync(CHUNKS_DIR, { recursive: true })
if (!fs.existsSync(FILES_DIR)) fs.mkdirSync(FILES_DIR, { recursive: true })

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const fileHash = req.query.fileHash as string
    if (!fileHash) {
      cb(new Error('fileHash is required'), '')
      return
    }
    const chunkDir = path.join(CHUNKS_DIR, fileHash)
    if (!fs.existsSync(chunkDir)) fs.mkdirSync(chunkDir, { recursive: true })
    cb(null, chunkDir)
  },
  filename: (req, file, cb) => {
    const chunkIndex = req.query.chunkIndex as string
    if (!chunkIndex) {
      cb(new Error('chunkIndex is required'), '')
      return
    }
    cb(null, chunkIndex)
  },
})

const upload = multer({ storage })

router.post('/check', async (req: Request, res: Response): Promise<void> => {
  try {
    const { fileHash } = req.body
    const filePath = path.join(FILES_DIR, fileHash)

    if (fs.existsSync(filePath)) {
      const files = fs.readdirSync(filePath)
      if (files.length > 0) {
        const fileName = files[0]
        res.json({
          success: true,
          exists: true,
          url: `/uploads/${fileHash}/${fileName}`,
        })
        return
      }
    }

    res.json({
      success: true,
      exists: false,
    })
  } catch (err) {
    res.status(500).json({
      success: false,
      error: 'Check file failed',
    })
  }
})

router.get('/uploaded', async (req: Request, res: Response): Promise<void> => {
  try {
    const { fileHash } = req.query as { fileHash: string }
    const chunkDir = path.join(CHUNKS_DIR, fileHash)

    const uploadedChunks: number[] = []

    if (fs.existsSync(chunkDir)) {
      const files = fs.readdirSync(chunkDir)
      files.forEach((file) => {
        const index = parseInt(file, 10)
        if (!isNaN(index)) {
          uploadedChunks.push(index)
        }
      })
    }

    res.json({
      success: true,
      uploadedChunks: uploadedChunks.sort((a, b) => a - b),
    })
  } catch (err) {
    res.status(500).json({
      success: false,
      error: 'Get uploaded chunks failed',
    })
  }
})

router.post('/chunk', upload.single('chunk'), async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({
      success: true,
      message: 'Chunk uploaded successfully',
    })
  } catch (err) {
    res.status(500).json({
      success: false,
      error: 'Chunk upload failed',
    })
  }
})

router.post('/merge', async (req: Request, res: Response): Promise<void> => {
  try {
    const { fileHash, fileName, totalChunks } = req.body
    const chunkDir = path.join(CHUNKS_DIR, fileHash)
    const fileDir = path.join(FILES_DIR, fileHash)

    if (!fs.existsSync(fileDir)) fs.mkdirSync(fileDir, { recursive: true })

    const ext = path.extname(fileName)
    const outputFileName = `${fileHash}${ext}`
    const outputPath = path.join(fileDir, outputFileName)

    const writeStream = fs.createWriteStream(outputPath)

    for (let i = 0; i < totalChunks; i++) {
      const chunkPath = path.join(chunkDir, String(i))
      if (!fs.existsSync(chunkPath)) {
        writeStream.close()
        res.status(400).json({
          success: false,
          error: `Missing chunk ${i}`,
        })
        return
      }
      const chunkData = fs.readFileSync(chunkPath)
      writeStream.write(chunkData)
    }

    writeStream.end()

    writeStream.on('finish', () => {
      fs.rmSync(chunkDir, { recursive: true, force: true })

      res.json({
        success: true,
        url: `/uploads/${fileHash}/${outputFileName}`,
      })
    })

    writeStream.on('error', () => {
      res.status(500).json({
        success: false,
        error: 'Merge chunks failed',
      })
    })
  } catch (err) {
    res.status(500).json({
      success: false,
      error: 'Merge chunks failed',
    })
  }
})

export default router
