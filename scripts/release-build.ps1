# Release build of the bootleg desktop app on Windows x64, with the same steps CI runs (.github/workflows/build.yml).
#   pwsh scripts/release-build.ps1 [-SkipTests]
# Output: release\bootleg-<version>-windows-x64-setup.exe and release\release-manifest.json (schema 1, the same
# shape scripts/release-build.sh writes). Nothing is tagged, committed, or pushed.
# A build from a modified tree says so: the file is named -dirty and the manifest records it.
# Needs: Node 22+, Rust (MSVC toolchain), the Visual Studio C++ build tools, WebView2, ffmpeg, Google Chrome, and
# Git for Windows (its bash runs the self-test). docs/RELEASING.md has the list and the install commands.
#
# The self-test of the built app is reported but does not stop the build on Windows, as in CI: it is new there and
# listed as a known failure in docs/RELEASING.md. Its real result is written into the manifest either way.
param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$NativeTestManifests = @('src-tauri/features/cd', 'plugins/checker/native', 'src-tauri/features/capture', 'plugins/acoustid/native', 'src-tauri/plugin-api')
$Out = 'release'
$ManifestPath = Join-Path $Out 'release-manifest.json'
$Version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$Commit = (git rev-parse HEAD).Trim()
$IsDirty = [bool](git status --porcelain)
$TagCommit = git rev-parse --verify --quiet "v$Version^{commit}" 2>$null
$IsTagged = ($LASTEXITCODE -eq 0) -and ($TagCommit.Trim() -eq $Commit)
$Suffix = if ($IsDirty) { '-dirty' } else { '' }
$Target = 'windows-x64'
$Steps = [System.Collections.Generic.List[object]]::new()
$Artifacts = [System.Collections.Generic.List[object]]::new()

function Add-Step($Name, $Status, $Note = '') { $Steps.Add([ordered]@{ name = $Name; status = $Status; note = $Note }) }
function Write-Manifest($Result) {
  [ordered]@{
    schema = 1; component = 'bootleg-desktop'; version = $Version; commit = $Commit; dirty = $IsDirty; tagged = $IsTagged
    host = 'windows-x64'; builtAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); result = $Result
    steps = @($Steps); artifacts = @($Artifacts)
  } | ConvertTo-Json -Depth 5 | Set-Content -Path $ManifestPath -Encoding utf8
}
# Invoke-Step <name> <script block>: a failing step is recorded, the manifest says "failed", and the script stops.
function Invoke-Step($Name, [scriptblock]$Body) {
  Write-Host "`n== $Name"
  $global:LASTEXITCODE = 0
  & $Body
  if ($LASTEXITCODE -ne 0) { Add-Step $Name 'fail'; Write-Manifest 'failed'; Write-Error "release-build: $Name failed"; exit 1 }
  Add-Step $Name 'pass'
}

# Only a folder this script made (it holds our manifest) or an empty one is ever cleared.
if ((Test-Path $Out) -and -not (Test-Path $ManifestPath) -and (Get-ChildItem $Out -Force)) {
  Write-Error "release-build: $Out\ exists and was not made by this script; move it away first"; exit 2
}
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory $Out | Out-Null

foreach ($tool in 'node', 'npm', 'cargo', 'ffmpeg', 'git') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Write-Error "release-build: $tool is not installed (docs/RELEASING.md lists what each host needs)"; exit 2 }
}

Invoke-Step 'install' { npm ci --no-audit --no-fund }
if ($SkipTests) {
  Add-Step 'tests' 'skipped' '-SkipTests'; Add-Step 'native-tests' 'skipped' '-SkipTests'
} else {
  Invoke-Step 'tests' { npm test }
  Invoke-Step 'native-tests' { foreach ($dir in $NativeTestManifests) { cargo test --manifest-path "$dir/Cargo.toml"; if ($LASTEXITCODE -ne 0) { return } } }
}
Invoke-Step 'build' { npx tauri build --bundles nsis }

$Bash = Get-Command bash -ErrorAction SilentlyContinue
if (-not $Bash) {
  Add-Step 'self-test' 'not-run' 'bash (Git for Windows) is not installed'
} else {
  Write-Host "`n== self-test"
  & $Bash.Source scripts/selftest.sh src-tauri/target/release/bootleg.exe
  if ($LASTEXITCODE -eq 0) { Add-Step 'self-test' 'pass' } else { Add-Step 'self-test' 'fail' 'known failure on Windows, not blocking (docs/RELEASING.md)' }
}

# Tauri names the installer after the version, so exactly this build's file is picked up, not an older one's
$Built = Get-ChildItem 'src-tauri/target/release/bundle/nsis' -Filter "bootleg_${Version}_*-setup.exe" | Select-Object -First 1
if (-not $Built) { Add-Step 'package' 'fail' "no installer for $Version"; Write-Manifest 'failed'; Write-Error 'release-build: no installer was produced'; exit 1 }
$Installer = "bootleg-$Version$Suffix-$Target-setup.exe"
Copy-Item $Built.FullName (Join-Path $Out $Installer)
$Artifacts.Add([ordered]@{
  file = $Installer; target = $Target; bytes = (Get-Item (Join-Path $Out $Installer)).Length
  sha256 = (Get-FileHash (Join-Path $Out $Installer) -Algorithm SHA256).Hash.ToLower()
})
Add-Step 'package' 'pass'

Write-Manifest 'complete'
Write-Host "`nbootleg $Version ($($Commit.Substring(0, 7))$Suffix) for $Target -> $Out\"
Get-ChildItem $Out
