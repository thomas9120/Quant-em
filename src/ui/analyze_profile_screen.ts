import type { CliRenderer } from "@opentui/core"
import {
  BoxRenderable,
  TextRenderable,
  SelectRenderable,
  type SelectOption,
  type KeyEvent,
} from "@opentui/core"
import { popScreen, setCleanup } from "./navigator"
import { loadConfig } from "../lib/config"
import { formatFileSize, collectGgufTargets, type CollectedGgufTarget } from "../lib/file_utils"
import { createProcessPanel } from "./components/process_panel"
import {
  analyzeGgufFile,
  buildProfileFileName,
  saveExtractedProfile,
  type ExtractedProfileResult,
} from "../lib/gguf_profile_extractor"
import * as path from "path"

function formatTypeCounts(typeCounts: Record<string, number>): string {
  return Object.entries(typeCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type, count]) => `${type}:${count}`)
    .join("  ")
}

function formatTargetOption(target: CollectedGgufTarget, compactLayout: boolean): SelectOption {
  if (!target.isSharded) {
    return {
      name: target.displayName,
      description: compactLayout ? formatFileSize(target.totalSize) : `${target.labelPath} (${formatFileSize(target.totalSize)})`,
      value: target.fullPath,
    }
  }

  const shardSummary = target.missingShards.length > 0
    ? `${target.shardCount}/${target.expectedShardCount} shards, missing ${target.missingShards.length}`
    : `${target.shardCount} shards`

  return {
    name: `${target.displayName} (${shardSummary})`,
    description: compactLayout
      ? `${shardSummary}, ${formatFileSize(target.totalSize)}`
      : `${target.labelPath} (${shardSummary}, ${formatFileSize(target.totalSize)})`,
    value: target.fullPath,
  }
}

export function createAnalyzeProfileScreen(renderer: CliRenderer): BoxRenderable {
  const ctx = renderer
  const config = loadConfig()
  const compactLayout = renderer.height < 30
  const targets = collectGgufTargets(config.sourceModelsDir, config.outputModelsDir)
  const fileListHeight = compactLayout ? 5 : 8

  let analyzing = false
  let latestResult: ExtractedProfileResult | null = null
  let latestFile: string | null = null
  let savedPath: string | null = null

  const container = new BoxRenderable(ctx, {
    id: "analyze-profile-screen",
    flexDirection: "column",
    height: "100%",
    width: "100%",
    padding: 1,
  })

  const title = new TextRenderable(ctx, {
    id: "analyze-profile-title",
    content: "=== Analyze GGUF Quantization Profile ===",
    fg: "cyan",
    height: 1,
  })
  container.add(title)

  if (targets.length === 0) {
    const noFiles = new TextRenderable(ctx, {
      id: "no-analyze-gguf",
      content: "No GGUF files found in source_models/ or output_models/",
      fg: "yellow",
    })
    container.add(noFiles)
    const hint = new TextRenderable(ctx, {
      id: "analyze-profile-hint",
      content: "Esc: back",
      fg: "gray",
    })
    container.add(hint)
    const onKey = (key: KeyEvent) => {
      if (key.name === "escape") popScreen()
    }
    renderer.keyInput.on("keypress", onKey)
    setCleanup(() => renderer.keyInput.off("keypress", onKey))
    return container
  }

  const fileLabel = new TextRenderable(ctx, {
    id: "analyze-file-label",
    content: "Select reference GGUF file:",
    fg: "white",
    height: 1,
  })
  container.add(fileLabel)

  const fileOptions: SelectOption[] = targets.map((target) => formatTargetOption(target, compactLayout))

  const fileSelect = new SelectRenderable(ctx, {
    id: "analyze-file-select",
    height: Math.min(Math.max(fileOptions.length + 2, 4), fileListHeight),
    options: fileOptions,
    backgroundColor: "black",
    textColor: "white",
    focusedBackgroundColor: "black",
    focusedTextColor: "white",
    selectedBackgroundColor: "cyan",
    selectedTextColor: "black",
    selectedDescriptionColor: "black",
    selectedIndex: 0,
    showDescription: !compactLayout,
  })
  container.add(fileSelect)

  const panel = createProcessPanel(ctx, "analyze-profile-panel")
  container.add(panel.container)

  const hint = new TextRenderable(ctx, {
    id: "analyze-profile-hint",
    content: "Enter: analyze | S: save profile after preview | Esc: back",
    fg: "gray",
    height: 1,
  })
  container.add(hint)

  function renderPreview(result: ExtractedProfileResult, filePath: string) {
    panel.clear()
    panel.setStatus(savedPath ? "Saved" : "Preview ready")
    const referenceName = result.profile.source?.fileName || path.basename(filePath)
    const shardNote = result.shardCount > 1 ? ` (${result.shardCount} shards)` : ""
    panel.addLine(`Reference: ${referenceName}${shardNote}`, "cyan")
    panel.addLine(`Profile: ${result.profile.name}`, "white")
    panel.addLine(`Base type: ${result.profile.baseQuantType}`, "white")
    panel.addLine(`Tensors: ${result.tensorCount}`, "white")
    panel.addLine(`Type counts: ${formatTypeCounts(result.typeCounts) || "none"}`, "gray")
    panel.addLine(`Generated rules: ${result.generatedRuleCount}`, "white")
    if (result.profile.tokenEmbeddingType) panel.addLine(`Token embedding override: ${result.profile.tokenEmbeddingType}`, "white")
    if (result.profile.outputTensorType) panel.addLine(`Output tensor override: ${result.profile.outputTensorType}`, "white")
    for (const warning of result.warnings) {
      panel.addLine(warning, "yellow")
    }
    if (savedPath) {
      panel.addLine(`Saved: ${savedPath}`, "green")
    } else {
      panel.addLine(`Destination: ${path.join(config.quantProfilesDir, buildProfileFileName(result.profile))}`, "cyan")
      panel.addLine("S: save profile | Enter: analyze again | Esc: back", "gray")
    }
  }

  async function analyzeSelected() {
    const selected = fileSelect.getSelectedOption()?.value as string | undefined
    if (!selected || analyzing) return

    analyzing = true
    latestResult = null
    latestFile = selected
    savedPath = null
    panel.clear()
    panel.setStatus("Analyzing")

    try {
      const result = await analyzeGgufFile(selected, config, {
        onProgress: (message) => panel.addLine(message, "cyan"),
      })
      latestResult = result
      renderPreview(result, selected)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      panel.clear()
      panel.setStatus("Analyze failed")
      panel.addLine(message, "red")
      if (message.startsWith("Incomplete sharded GGUF")) {
        panel.addLine("Ensure all GGUF shards are in the same folder, then try again.", "yellow")
      } else {
        panel.addLine("Check Setup/Settings for llama.cpp source availability, then try again.", "yellow")
      }
    } finally {
      analyzing = false
    }
  }

  function saveLatest() {
    if (!latestResult || !latestFile || savedPath) return
    savedPath = saveExtractedProfile(latestResult.profile, config.quantProfilesDir)
    renderPreview(latestResult, latestFile)
  }

  const onKey = (key: KeyEvent) => {
    if (key.name === "escape") {
      popScreen()
      return
    }
    if (key.name === "s") {
      saveLatest()
      return
    }
    if (key.name === "return" || key.name === "enter") {
      analyzeSelected()
    }
  }

  fileSelect.on("itemSelected", () => {
    analyzeSelected()
  })

  renderer.keyInput.on("keypress", onKey)
  setCleanup(() => renderer.keyInput.off("keypress", onKey))

  process.nextTick(() => {
    fileSelect.focus()
  })

  return container
}
