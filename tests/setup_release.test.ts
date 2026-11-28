import { describe, expect, test } from "bun:test"
import { findAssetForBackend, selectLatestPrerelease, type GitHubRelease } from "../src/lib/setup_release"

function asset(name: string) {
  return {
    name,
    browser_download_url: `https://example.test/${name}`,
    size: 1024,
  }
}

describe("setup release asset selection", () => {
  test("selects Windows CUDA 12 zip without matching decoys", () => {
    const release: GitHubRelease = {
      tag_name: "b9999",
      assets: [
        asset("llama-b9999-bin-win-cpu-x64.zip"),
        asset("llama-b9999-bin-win-cuda-12.4-x64.tar.gz"),
        asset("other-b9999-bin-win-cuda-12.4-x64.zip"),
        asset("llama-b9999-bin-win-cuda-12.4-x64.zip"),
      ],
    }

    expect(findAssetForBackend(release, "cuda-12", "win32", "x64")?.name).toBe(
      "llama-b9999-bin-win-cuda-12.4-x64.zip",
    )
  })

  test("selects Linux CPU tarball using ubuntu platform naming", () => {
    const release: GitHubRelease = {
      tag_name: "b9999",
      assets: [
        asset("llama-b9999-bin-win-cpu-x64.zip"),
        asset("llama-b9999-bin-ubuntu-x64.tar.gz"),
      ],
    }

    expect(findAssetForBackend(release, "cpu", "linux", "x64")?.name).toBe(
      "llama-b9999-bin-ubuntu-x64.tar.gz",
    )
  })

  test("selects macOS ARM64 CPU tarball and rejects unsupported platform/backend combinations", () => {
    const release: GitHubRelease = {
      tag_name: "b9999",
      assets: [
        asset("llama-b9999-bin-macos-arm64.tar.gz"),
        asset("llama-b9999-bin-macos-arm64.zip"),
      ],
    }

    expect(findAssetForBackend(release, "cpu", "darwin", "arm64")?.name).toBe(
      "llama-b9999-bin-macos-arm64.tar.gz",
    )
    expect(findAssetForBackend(release, "cuda-13", "darwin", "arm64")).toBeNull()
    expect(findAssetForBackend(release, "cpu", "darwin", "x64")).toBeNull()
  })
})

describe("selectLatestPrerelease", () => {
  test("returns the first pre-release in a newest-first list", () => {
    const releases: GitHubRelease[] = [
      { tag_name: "b11000", prerelease: true, assets: [] },
      { tag_name: "v1.1.0", prerelease: false, assets: [] },
      { tag_name: "b10999", prerelease: true, assets: [] },
    ]

    expect(selectLatestPrerelease(releases)?.tag_name).toBe("b11000")
  })

  test("skips regular releases and picks the newest pre-release", () => {
    const releases: GitHubRelease[] = [
      { tag_name: "v1.1.0", prerelease: false, assets: [] },
      { tag_name: "b10998", prerelease: true, assets: [] },
      { tag_name: "b10997", prerelease: true, assets: [] },
    ]

    expect(selectLatestPrerelease(releases)?.tag_name).toBe("b10998")
  })

  test("skips drafts and releases without the prerelease flag", () => {
    const releases: GitHubRelease[] = [
      { tag_name: "b10996", prerelease: true, draft: true, assets: [] },
      { tag_name: "v1.1.0", draft: false, assets: [] },
      { tag_name: "b10995", prerelease: true, assets: [] },
    ]

    expect(selectLatestPrerelease(releases)?.tag_name).toBe("b10995")
  })

  test("returns null when no pre-releases exist", () => {
    expect(selectLatestPrerelease([])).toBeNull()
    expect(
      selectLatestPrerelease([
        { tag_name: "v1.1.0", prerelease: false, assets: [] },
      ]),
    ).toBeNull()
  })
})

describe("findAssetForBackend arch selection", () => {
  test("selects x64 build over arm64 build on Windows x64", () => {
    const release: GitHubRelease = {
      tag_name: "b9999",
      assets: [
        asset("llama-b9999-bin-win-cpu-arm64.zip"),
        asset("llama-b9999-bin-win-cpu-x64.zip"),
      ],
    }

    expect(findAssetForBackend(release, "cpu", "win32", "x64")?.name).toBe(
      "llama-b9999-bin-win-cpu-x64.zip",
    )
  })

  test("selects x64 build over arm64 build on Linux x64", () => {
    const release: GitHubRelease = {
      tag_name: "b9999",
      assets: [
        asset("llama-b9999-bin-ubuntu-arm64.tar.gz"),
        asset("llama-b9999-bin-ubuntu-x64.tar.gz"),
      ],
    }

    expect(findAssetForBackend(release, "cpu", "linux", "x64")?.name).toBe(
      "llama-b9999-bin-ubuntu-x64.tar.gz",
    )
  })
})
