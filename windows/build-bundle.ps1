# Builds the portable Windows bundle: Threebot.exe + app/ + runtime/bun.exe (runtime/node.exe with -Runtime node).
#
#   powershell -ExecutionPolicy Bypass -File windows\build-bundle.ps1
#
# fork: the bundle carries Bun by default (runtime\bun.exe); -Runtime node ships runtime\node.exe instead, the bundle it
# always was (docs/design/BUN.md, slices 6 and 7). The launcher runs whichever one the bundle has.
#
# Output: dist\windows\Threebot-<version>-win64\ and Threebot-<version>-win64.zip
param(
  [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) "dist\windows"),
  [string]$NodeExe = "",
  [switch]$SkipZip,
  # fork: the runtime the bundle carries, and where its bun.exe is (default: bun.exe on PATH).
  [ValidateSet("node", "bun")][string]$Runtime = "bun",
  [string]$BunExe = ""
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $repo "package.json") -Raw | ConvertFrom-Json).version
$name = "Threebot-$version-win64"
$bundle = Join-Path $OutDir $name

if (-not (Test-Path (Join-Path $repo "web\dist\index.html"))) {
  throw "web\dist is missing. Build the web app first: bun install --cwd web; bun run --cwd web build"
}

# fork: the Node lookup only applies to a Node bundle; a Bun bundle needs no node.exe to build.
if ($Runtime -eq "bun" -and $NodeExe) { throw "-NodeExe does not apply to -Runtime bun; pass -BunExe <path>" }
if ($Runtime -eq "node" -and $BunExe) { throw "-BunExe only applies to -Runtime bun" }
if ($Runtime -eq "bun" -and -not $BunExe) {
  $BunExe = (Get-Command bun.exe -ErrorAction SilentlyContinue).Source
  if (-not $BunExe) { throw "bun.exe not found on PATH; pass -BunExe <path>" }
}
if ($Runtime -eq "node" -and -not $NodeExe) {
  $NodeExe = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $NodeExe) { throw "node.exe not found on PATH; pass -NodeExe <path>" }
}

Write-Host "bundle: $bundle"
if (Test-Path $bundle) { Remove-Item -Recurse -Force $bundle }
New-Item -ItemType Directory -Force -Path (Join-Path $bundle "app"), (Join-Path $bundle "runtime") | Out-Null

# The app: the gateway with its dependencies, and the built web app.
$copy = @{
  "server"        = "app\server"
  "shared"        = "app\shared"
  "web\dist"      = "app\web\dist"
  "assets"        = "app\assets"
}
foreach ($from in $copy.Keys) {
  $to = Join-Path $bundle $copy[$from]
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  robocopy (Join-Path $repo $from) $to /E /NFL /NDL /NJH /NJS /NP /XD node_modules /XF *.test.mts *.test.mjs | Out-Null
  # robocopy uses 1-7 for success; 8 and above are real failures. PowerShell 5.1 does not turn
  # native exit codes into errors, so check explicitly or a broken bundle looks successful.
  if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $from with exit code $LASTEXITCODE" }
}
robocopy (Join-Path $repo "server\node_modules") (Join-Path $bundle "app\server\node_modules") /E /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed for server\\node_modules with exit code $LASTEXITCODE" }

foreach ($file in @("package.json", "README.md", "LICENSE", "NOTICE", "PRIVACY.md", ".env.example")) {
  $source = Join-Path $repo $file
  if (Test-Path $source) { Copy-Item $source (Join-Path $bundle "app\$file") -Force }
}
Set-Content -Path (Join-Path $bundle "app\VERSION") -Value $version -NoNewline

# The runtime and the launcher.
if ($Runtime -eq "bun") {
  # fork: only bun.exe goes in runtime\; the launcher picks the runtime from what is there.
  if (-not (Test-Path $BunExe)) { throw "bun.exe not found at $BunExe" }
  Copy-Item $BunExe (Join-Path $bundle "runtime\bun.exe") -Force
  Write-Host "runtime: bun $(& $BunExe --version)"
} else {
  Copy-Item $NodeExe (Join-Path $bundle "runtime\node.exe") -Force
}
& (Join-Path $PSScriptRoot "launcher\build.ps1") -Out (Join-Path $bundle "Threebot.exe") -IconPng (Join-Path $repo "web\public\icon-512.png")
if (-not (Test-Path (Join-Path $bundle "Threebot.exe"))) { throw "launcher build did not produce Threebot.exe" }
Copy-Item (Join-Path $PSScriptRoot "launcher\threebot.ico") (Join-Path $bundle "threebot.ico") -Force
if (Test-Path (Join-Path $PSScriptRoot "README.txt")) {
  Copy-Item (Join-Path $PSScriptRoot "README.txt") (Join-Path $bundle "README.txt") -Force
  if ($Runtime -eq "bun") {
    # fork: README.txt is written for the Node bundle. A Bun bundle says bun.exe, and its commands carry the
    # flag the launcher passes, so the three sentences that name the runtime are checked before they are swapped.
    $readme = Join-Path $bundle "README.txt"
    $text = [System.IO.File]::ReadAllText($readme)
    foreach ($marker in @("Node.js is included in", "bundled Node)", "runtime\node.exe app\")) {
      if (-not $text.Contains($marker)) { throw "README.txt no longer contains '$marker'; update the Bun wording in build-bundle.ps1" }
    }
    $text = $text.Replace("Node.js is included in", "Bun is included in").Replace("bundled Node)", "bundled Bun)")
    $text = $text.Replace("runtime\node.exe app\", "runtime\node.exe --no-env-file app\").Replace("node.exe", "bun.exe")
    [System.IO.File]::WriteAllText($readme, $text)
  }
}

$size = [math]::Round(((Get-ChildItem $bundle -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
Write-Host "built $bundle ($size MB)"

if (-not $SkipZip) {
  # Build the archive outside the output folder: zipping the folder that will hold the zip
  # makes the archive include itself.
  $zip = Join-Path $OutDir "$name.zip"
  # A unique staging name avoids clobbering another build's archive in the shared temp folder.
  $temp = Join-Path $env:TEMP "$name-$([guid]::NewGuid().ToString('N')).zip"
  Remove-Item -Force $zip -ErrorAction SilentlyContinue
  Write-Host "zipping to $zip"
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory($bundle, $temp, [System.IO.Compression.CompressionLevel]::Optimal, $true)
  Move-Item $temp $zip -Force
  Write-Host "zip: $([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB"
}
