<#
.SYNOPSIS
  Dual-track Windows release packager for StarVessel v2.

.DESCRIPTION
  Builds the UI bundle, release `sv.exe` daemon, stages the Tauri sidecar
  (`target/tauri-sidecar/sv-<triple>.exe` -> installed as sibling `sv.exe` next to
  `starvessel-desktop.exe`), and produces Windows NSIS installers for:
    - standard (~15-25 MB target): embeds ~1.8 MB WebView2 Evergreen Bootstrapper
    - offline  (~140-170 MB target): embeds ~127 MB Evergreen Standalone WebView2
      Offline Installer for China / air-gapped enterprise environments.

.PARAMETER Track
  standard | offline | both (default: both)

.PARAMETER Arch
  x64 (certified v2.0) | arm64 (experimental until v2.1). Default: x64.

.PARAMETER OutDir
  Output directory for installers and SHA256SUMS.txt (default: dist\windows).

.PARAMETER SkipUiBuild
  Reuse existing apps/ui/dist bundle instead of running `pnpm run build:ui`.
#>
[CmdletBinding()]
param(
    [ValidateSet("standard", "offline", "both")]
    [string]$Track = "both",

    [ValidateSet("x64", "arm64")]
    [string]$Arch = "x64",

    [string]$OutDir = "",

    [switch]$SkipUiBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$TauriConfPath = Join-Path $RootDir "apps\desktop-tauri\src-tauri\tauri.conf.json"
$TauriConf = Get-Content -Raw -Path $TauriConfPath | ConvertFrom-Json
$Version = $TauriConf.version

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $RootDir "dist\windows"
}

$TargetTriple = if ($Arch -eq "arm64") {
    Write-Warning "Windows arm64 packaging is experimental until StarVessel v2.1."
    "aarch64-pc-windows-msvc"
} else {
    "x86_64-pc-windows-msvc"
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host "=== StarVessel v2 Windows Dual-Track Packaging ==="
Write-Host "Version: $Version ($Arch / $TargetTriple)"
Write-Host "Track:   $Track"
Write-Host "Output:  $OutDir"

if (-not $SkipUiBuild) {
    Write-Host "[1/4] Building production UI bundle..."
    & pnpm --dir $RootDir run build:ui
    if ($LASTEXITCODE -ne 0) { throw "UI build failed with exit code $LASTEXITCODE" }
} else {
    Write-Host "[1/4] Skipping UI build (-SkipUiBuild)."
}

Write-Host "[2/4] Building release sv.exe daemon ($TargetTriple)..."
& cargo build --manifest-path (Join-Path $RootDir "Cargo.toml") --release -p sv-daemon --bin sv --target $TargetTriple
if ($LASTEXITCODE -ne 0) { throw "sv-daemon build failed with exit code $LASTEXITCODE" }

$SvBuilt = Join-Path $RootDir "target\$TargetTriple\release\sv.exe"
if (-not (Test-Path $SvBuilt)) {
    throw "Expected release sv.exe not found at $SvBuilt"
}

Write-Host "[3/4] Staging Tauri externalBin sidecar..."
$SidecarDir = Join-Path $RootDir "target\tauri-sidecar"
New-Item -ItemType Directory -Force -Path $SidecarDir | Out-Null
$SidecarTarget = Join-Path $SidecarDir "sv-$TargetTriple.exe"
Copy-Item -Force -Path $SvBuilt -Destination $SidecarTarget

$TracksToBuild = if ($Track -eq "both") { @("standard", "offline") } else { @($Track) }
$Produced = @()

Write-Host "[4/4] Building NSIS installer track(s)..."
foreach ($CurrentTrack in $TracksToBuild) {
    $OverlayConfig = Join-Path $RootDir "packaging\windows\tauri.$CurrentTrack.conf.json"
    if (-not (Test-Path $OverlayConfig)) {
        throw "Missing packaging overlay config: $OverlayConfig"
    }

    Write-Host "  -> Building '$CurrentTrack' track using $OverlayConfig..."
    $NsisDir = Join-Path $RootDir "apps\desktop-tauri\src-tauri\target\$TargetTriple\release\bundle\nsis"
    if (Test-Path $NsisDir) {
        Get-ChildItem -Path $NsisDir -Filter "*.exe" -ErrorAction SilentlyContinue | Remove-Item -Force
    }

    & pnpm --dir $RootDir --filter @starvessel/desktop-tauri exec tauri build `
        --target $TargetTriple `
        --bundles nsis `
        --config $OverlayConfig
    if ($LASTEXITCODE -ne 0) { throw "tauri build ($CurrentTrack) failed with exit code $LASTEXITCODE" }

    $BuiltExe = Get-ChildItem -Path $NsisDir -Filter "*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $BuiltExe) {
        throw "No NSIS installer .exe found in $NsisDir after building track '$CurrentTrack'"
    }

    $DestName = if ($CurrentTrack -eq "offline") {
        "StarVessel-$Version-win-$Arch-offline-webview2-setup.exe"
    } else {
        "StarVessel-$Version-win-$Arch-setup.exe"
    }
    $DestPath = Join-Path $OutDir $DestName
    Copy-Item -Force -Path $BuiltExe.FullName -Destination $DestPath

    $SizeMB = [Math]::Round((Get-Item $DestPath).Length / 1MB, 2)
    $TargetRange = if ($CurrentTrack -eq "offline") { "~140-170 MB" } else { "~15-25 MB" }
    Write-Host "  [OK] $DestName ($SizeMB MB; target $TargetRange)"
    $Produced += $DestPath
}

$SumsPath = Join-Path $OutDir "SHA256SUMS.txt"
$HashLines = foreach ($Artifact in $Produced) {
    $Hash = (Get-FileHash -Algorithm SHA256 -Path $Artifact).Hash.ToLowerInvariant()
    "$Hash  $(Split-Path -Leaf $Artifact)"
}
Set-Content -Path $SumsPath -Value $HashLines -Encoding UTF8

Write-Host "=== Windows Packaging Complete ==="
Write-Host "Checksums: $SumsPath"
