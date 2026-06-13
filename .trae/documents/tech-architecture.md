## 1. 架构设计

```mermaid
flowchart TB
    subgraph "前端 (Vue 3)"
        "A[文件选择组件]" --> "B[MD5计算模块 (SparkMD5)]"
        "B" --> "C[分片切割模块 (Blob.slice)]"
        "C" --> "D[上传管理器 (并发控制)]"
        "D" --> "E[Fetch API / XHR]"
    end
    subgraph "后端 (Express)"
        "F[分片上传接口 /upload/chunk]"
        "G[秒传检测接口 /upload/check]"
        "H[分片合并接口 /upload/merge]"
        "I[已上传分片查询 /upload/uploaded]"
    end
    "E" --> "|FormData| F"
    "E" --> "|MD5| G"
    "E" --> "|MD5| I"
    "E" --> "|MD5+文件名| H"
    subgraph "数据存储"
        "J[分片临时目录 chunks/]"
        "K[合并文件目录 uploads/]"
        "L[文件记录 (内存Map)]"
    end
    "F" --> "J"
    "H" --> "K"
    "H" --> "L"
    "G" --> "L"
    "I" --> "J"
```

## 2. 技术说明

- 前端：Vue 3（组合式API）+ TypeScript + 原生CSS + SparkMD5
- 初始化工具：vite-init（vue-express-ts 模板）
- 后端：Express@4 + TypeScript + multer（文件分片接收）
- 数据库：无，使用内存Map存储文件记录（演示用途）

## 3. 路由定义

| 路由 | 用途 |
|------|------|
| / | 上传页面主界面 |

## 4. API 定义

### 4.1 秒传检测

```
POST /api/upload/check
Request: { fileHash: string }
Response: { exists: boolean, url?: string }
```

### 4.2 分片上传

```
POST /api/upload/chunk
Request: FormData { fileHash, chunkIndex, chunk(Blob), fileName, totalChunks }
Response: { success: boolean }
```

### 4.3 查询已上传分片

```
GET /api/upload/uploaded?fileHash=xxx
Response: { uploadedChunks: number[] }
```

### 4.4 分片合并

```
POST /api/upload/merge
Request: { fileHash: string, fileName: string, totalChunks: number }
Response: { success: boolean, url?: string }
```

## 5. 前端核心模块

### 5.1 composables/useFileHash.ts

- 使用SparkMD5增量计算文件MD5
- 支持计算进度回调
- 分片读取文件，避免内存溢出

### 5.2 composables/useChunkUpload.ts

- Blob.slice()按5MB切割文件
- 并发控制（默认3-6个同时上传）
- 断点续传：跳过已上传分片
- 暂停/恢复控制
- 上传进度计算与回调

### 5.3 components/FileUploader.vue

- 主上传组件，整合所有功能
- 文件选择（拖拽+点击）
- 状态管理：计算MD5 → 秒传检测 → 分片上传 → 合并完成
- UI渲染：进度条、分片网格、操作按钮
