import * as fs from "fs"
import * as path from "path"
import { resolvePath } from "./config"
import type { ModelFile } from "../types"

const GGUF_MAGIC = 0x46554747

export function detectFileType(filePath: string): "gguf" | "safetensors" | "unknown" {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".gguf") return "gguf"
  if (ext === ".safetensors") return "safetensors"

  try {
    const fd = fs.openSync(filePath, "r")
    const buf = Buffer.alloc(4)
    fs.readSync(fd, buf, 0, 4, 0)
    fs.closeSync(fd)
    if (buf.readUInt32LE(0) === GGUF_MAGIC) return "gguf"
  } catch {
  }

  return "unknown"
}

export function getFileSize(filePath: string): number {
  try {
    const stat = fs.statSync(filePath)
    return stat.size
  } catch {
    return 0
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB"]
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const val = bytes / Math.pow(1024, i)
  return `${val.toFixed(1)} ${units[i]}`
}

export function scanForFiles(dir: string, extensions?: string[]): ModelFile[] {
  const fullDir = resolvePath(dir)
  const results: ModelFile[] = []

  if (!fs.existsSync(fullDir)) return results

  function walk(currentDir: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (extensions && extensions.length > 0) {
          if (!extensions.includes(ext)) continue
        }
        const fileType = detectFileType(fullPath)
        results.push({
          name: entry.name,
          path: path.relative(fullDir, fullPath),
          size: getFileSize(fullPath),
          type: fileType,
        })
      }
    }
  }

  walk(fullDir)
  return results.sort((a, b) => a.path.localeCompare(b.path))
}

export function scanForGgufFiles(dir: string): ModelFile[] {
  return scanForFiles(dir).filter((file) => file.type === "gguf")
}

export interface CollectedGgufFile {
  labelPath: string
  fullPath: string
  name: string
  size: number
}

export interface ParsedGgufShardName {
  prefix: string
  shardIndex: number
  shardCount: number
  padWidth: number
  extension: string
  baseFileName: string
}

export interface ResolvedGgufShards {
  isSharded: boolean
  baseFileName: string
  expectedCount: number
  shardPaths: string[]
  missingShards: string[]
}

export interface CollectedGgufTarget {
  displayName: string
  labelPath: string
  fullPath: string
  shardPaths: string[]
  shardCount: number
  expectedShardCount: number
  missingShards: string[]
  totalSize: number
  isSharded: boolean
}

const GGUF_SHARD_PATTERN = /^(.+)-(\d{4,})-of-(\d{4,})(\.gguf)$/i

export function parseGgufShardFileName(filePath: string): ParsedGgufShardName | null {
  const baseName = path.basename(filePath)
  const match = baseName.match(GGUF_SHARD_PATTERN)
  if (!match) return null

  const prefix = match[1] || ""
  const indexToken = match[2] || ""
  const countToken = match[3] || ""
  const extension = match[4] || ".gguf"

  if (!prefix || indexToken.length !== countToken.length) return null

  const shardIndex = Number(indexToken)
  const shardCount = Number(countToken)
  if (!Number.isInteger(shardIndex) || !Number.isInteger(shardCount)) return null
  if (shardCount < 2 || shardIndex < 1 || shardIndex > shardCount) return null

  return {
    prefix,
    shardIndex,
    shardCount,
    padWidth: countToken.length,
    extension,
    baseFileName: `${prefix}${extension}`,
  }
}

export function formatGgufShardFileName(
  prefix: string,
  shardIndex: number,
  shardCount: number,
  padWidth = 5,
  extension = ".gguf",
): string {
  const indexStr = String(shardIndex).padStart(padWidth, "0")
  const countStr = String(shardCount).padStart(padWidth, "0")
  return `${prefix}-${indexStr}-of-${countStr}${extension}`
}

export function resolveGgufShardPaths(filePath: string): ResolvedGgufShards {
  const fullPath = resolvePath(filePath)
  const parsed = parseGgufShardFileName(fullPath)
  if (!parsed) {
    return {
      isSharded: false,
      baseFileName: path.basename(fullPath),
      expectedCount: 1,
      shardPaths: [fullPath],
      missingShards: [],
    }
  }

  const dir = path.dirname(fullPath)
  const shardPaths: string[] = []
  const missingShards: string[] = []

  for (let i = 1; i <= parsed.shardCount; i++) {
    const expectedName = formatGgufShardFileName(
      parsed.prefix,
      i,
      parsed.shardCount,
      parsed.padWidth,
      parsed.extension,
    )
    const candidate = path.join(dir, expectedName)
    if (fs.existsSync(candidate)) {
      shardPaths.push(candidate)
    } else {
      missingShards.push(expectedName)
    }
  }

  return {
    isSharded: true,
    baseFileName: parsed.baseFileName,
    expectedCount: parsed.shardCount,
    shardPaths,
    missingShards,
  }
}

const IMATRIX_EXTENSIONS = [".gguf", ".imatrix", ".dat"]

function collectFilesFromDirs(
  sourceModelsDir: string,
  outputModelsDir: string,
  scan: (dir: string) => ModelFile[],
): CollectedGgufFile[] {
  return [
    ...scan(sourceModelsDir).map((file) => ({
      labelPath: path.join(sourceModelsDir, file.path),
      fullPath: resolvePath(path.join(sourceModelsDir, file.path)),
      name: file.name,
      size: file.size,
    })),
    ...scan(outputModelsDir).map((file) => ({
      labelPath: path.join(outputModelsDir, file.path),
      fullPath: resolvePath(path.join(outputModelsDir, file.path)),
      name: file.name,
      size: file.size,
    })),
  ].filter((file, index, all) => all.findIndex((candidate) => candidate.fullPath === file.fullPath) === index)
}

export function collectGgufFiles(sourceModelsDir: string, outputModelsDir: string): CollectedGgufFile[] {
  return collectFilesFromDirs(sourceModelsDir, outputModelsDir, scanForGgufFiles)
}

export function groupCollectedGgufFiles(files: CollectedGgufFile[]): CollectedGgufTarget[] {
  const targets: CollectedGgufTarget[] = []
  const shardGroups = new Map<string, {
    parsed: ParsedGgufShardName
    entries: Array<{ file: CollectedGgufFile; shardIndex: number }>
    targetIndex: number
  }>()

  const normalizeKeyPart = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value)

  for (const file of files) {
    const parsed = parseGgufShardFileName(file.fullPath)
    if (!parsed) {
      targets.push({
        displayName: file.name,
        labelPath: file.labelPath,
        fullPath: file.fullPath,
        shardPaths: [file.fullPath],
        shardCount: 1,
        expectedShardCount: 1,
        missingShards: [],
        totalSize: file.size,
        isSharded: false,
      })
      continue
    }

    const dir = path.dirname(file.fullPath)
    const groupKey = [
      normalizeKeyPart(dir),
      normalizeKeyPart(parsed.prefix),
      String(parsed.shardCount),
      String(parsed.padWidth),
    ].join("\0")

    let group = shardGroups.get(groupKey)
    if (!group) {
      const labelDir = path.dirname(file.labelPath)
      const groupedLabelPath = labelDir === "." ? parsed.baseFileName : path.join(labelDir, parsed.baseFileName)
      const placeholder: CollectedGgufTarget = {
        displayName: parsed.baseFileName,
        labelPath: groupedLabelPath,
        fullPath: file.fullPath,
        shardPaths: [],
        shardCount: 0,
        expectedShardCount: parsed.shardCount,
        missingShards: [],
        totalSize: 0,
        isSharded: true,
      }
      const targetIndex = targets.push(placeholder) - 1
      group = { parsed, entries: [], targetIndex }
      shardGroups.set(groupKey, group)
    }

    group.entries.push({ file, shardIndex: parsed.shardIndex })
  }

  for (const group of shardGroups.values()) {
    group.entries.sort((a, b) => a.shardIndex - b.shardIndex)
    const presentByIndex = new Map<number, CollectedGgufFile>()
    for (const entry of group.entries) {
      if (!presentByIndex.has(entry.shardIndex)) {
        presentByIndex.set(entry.shardIndex, entry.file)
      }
    }

    const shardPaths: string[] = []
    const missingShards: string[] = []
    let totalSize = 0

    for (let i = 1; i <= group.parsed.shardCount; i++) {
      const found = presentByIndex.get(i)
      if (found) {
        shardPaths.push(found.fullPath)
        totalSize += found.size
      } else {
        missingShards.push(
          formatGgufShardFileName(
            group.parsed.prefix,
            i,
            group.parsed.shardCount,
            group.parsed.padWidth,
            group.parsed.extension,
          ),
        )
      }
    }

    const target = targets[group.targetIndex]!
    target.fullPath = shardPaths[0] || target.fullPath
    target.shardPaths = shardPaths
    target.shardCount = shardPaths.length
    target.missingShards = missingShards
    target.totalSize = totalSize
  }

  return targets
}

export function collectGgufTargets(sourceModelsDir: string, outputModelsDir: string): CollectedGgufTarget[] {
  return groupCollectedGgufFiles(collectGgufFiles(sourceModelsDir, outputModelsDir))
}

export function collectImatrixFiles(sourceModelsDir: string, outputModelsDir: string): CollectedGgufFile[] {
  return collectFilesFromDirs(sourceModelsDir, outputModelsDir, (dir) => scanForFiles(dir, IMATRIX_EXTENSIONS))
}

export function scanForSafetensorsDirs(dir: string): string[] {
  const fullDir = resolvePath(dir)
  if (!fs.existsSync(fullDir)) return []

  const dirs: string[] = []

  function walk(currentDir: string, relativePath: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    let hasSafetensors = false
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".safetensors")) {
        hasSafetensors = true
        break
      }
    }
    if (hasSafetensors && relativePath) {
      dirs.push(relativePath)
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const subDir = path.join(currentDir, entry.name)
        const relPath = relativePath ? path.join(relativePath, entry.name) : entry.name
        walk(subDir, relPath)
      }
    }
  }

  walk(fullDir, "")
  return dirs.sort()
}

export function listSubdirs(dir: string): string[] {
  const fullDir = resolvePath(dir)
  if (!fs.existsSync(fullDir)) return []

  return fs
    .readdirSync(fullDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
}

export function fileExists(filePath: string): boolean {
  try {
    return fs.existsSync(resolvePath(filePath))
  } catch {
    return false
  }
}

const WINDOWS_RESERVED_NAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
])

export function sanitizeDirName(name: string): string {
  const cleaned = name
    .replace(/[\x00-\x1f\\/]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!cleaned) return "model"
  if (WINDOWS_RESERVED_NAMES.has(cleaned.replace(/\.+$/, "").toUpperCase())) {
    return `${cleaned}-model`
  }
  return cleaned
}

export function isSafeFileName(name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed) return false
  if (/[\x00-\x1f]/.test(trimmed)) return false
  if (/[\\/:*?"<>|]/.test(trimmed)) return false
  const stem = trimmed.replace(/\.+$/, "").toUpperCase()
  if (WINDOWS_RESERVED_NAMES.has(stem)) return false
  return true
}

export function removeDirIfEmpty(dir: string): void {
  try {
    const full = resolvePath(dir)
    if (fs.existsSync(full) && fs.readdirSync(full).length === 0) {
      fs.rmdirSync(full)
    }
  } catch {
  }
}

const GGUF_VALUE_SIZES: Record<number, number> = {
  0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4,
  6: 4, 7: 1, 10: 8, 11: 8, 12: 8, 14: 2,
}

function readU64(fd: number, offset: number): bigint {
  const buf = Buffer.alloc(8)
  fs.readSync(fd, buf, 0, 8, offset)
  return buf.readBigUInt64LE(0)
}

function readU32(fd: number, offset: number): number {
  const buf = Buffer.alloc(4)
  fs.readSync(fd, buf, 0, 4, offset)
  return buf.readUInt32LE(0)
}

function skipGgufValue(fd: number, offset: number, type: number): number | null {
  const fixed = GGUF_VALUE_SIZES[type]
  if (fixed !== undefined) return fixed

  if (type === 8) {
    const len = Number(readU64(fd, offset))
    return 8 + len
  }

  if (type === 9) {
    const elemType = readU32(fd, offset)
    const count = Number(readU64(fd, offset + 4))
    if (elemType === 8) {
      let dataOffset = 12
      for (let i = 0; i < count; i++) {
        const strLen = Number(readU64(fd, offset + dataOffset))
        dataOffset += 8 + strLen
      }
      return dataOffset
    }
    const elemSize = GGUF_VALUE_SIZES[elemType]
    if (elemSize === undefined) return null
    return 12 + count * elemSize
  }

  return null
}

export function getGgufLayerCount(filePath: string): number | null {
  let result: number | null = null
  const MAX_METADATA_KV_COUNT = 10000
  const MAX_KEY_LENGTH = 4096
  const fd = fs.openSync(filePath, "r")
  try {
    const header = Buffer.alloc(24)
    fs.readSync(fd, header, 0, 24, 0)

    if (header.readUInt32LE(0) === GGUF_MAGIC) {
      const metadataKvCount = Number(header.readBigUInt64LE(16))
      if (metadataKvCount > MAX_METADATA_KV_COUNT) return null
      let offset = 24

      for (let i = 0; i < metadataKvCount; i++) {
        const keyLen = Number(readU64(fd, offset))
        if (keyLen > MAX_KEY_LENGTH) return null
        offset += 8

        const keyBuf = Buffer.alloc(keyLen)
        fs.readSync(fd, keyBuf, 0, keyLen, offset)
        const key = keyBuf.toString("utf-8")
        offset += keyLen

        const valueType = readU32(fd, offset)
        offset += 4

        if (key.endsWith(".block_count") && valueType === 4) {
          result = readU32(fd, offset)
          break
        }

        const skip = skipGgufValue(fd, offset, valueType)
        if (skip === null) break
        offset += skip
      }
    }
  } catch {
    result = null
  } finally {
    fs.closeSync(fd)
  }
  return result
}
