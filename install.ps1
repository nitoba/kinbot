# Install Kinbot on Windows:  irm https://raw.githubusercontent.com/nitoba/kinbot/main/install.ps1 | iex
# (Or download Kinbot-Setup-<version>.exe from the releases for a one-click install.)
# Downloads a release, checks its SHA-256, installs it in %KINBOT_HOME%\runtime\versions.
$ErrorActionPreference = "Stop"
$Repo = "nitoba/kinbot"
# fork: the settings still work under their Threebot names; the new name wins, and the old one is said to be going away.
foreach ($name in @("VERSION", "INSTALL_BIN_DIR", "RELEASE_BASE_URL")) {
  $old = [Environment]::GetEnvironmentVariable("THREEBOT_$name")
  if ($old -and -not [Environment]::GetEnvironmentVariable("KINBOT_$name")) {
    [Environment]::SetEnvironmentVariable("KINBOT_$name", $old, "Process")
    Write-Host "Warning: THREEBOT_$name still works, but is going away: use KINBOT_$name."
  }
}
$LegacyHome = Join-Path $env:USERPROFILE ".threebot"
$DefaultHome = Join-Path $env:USERPROFILE ".kinbot"
if (-not $env:KINBOT_HOME -and $env:THREEBOT_HOME -and $env:THREEBOT_HOME -ne $LegacyHome) {
  $env:KINBOT_HOME = $env:THREEBOT_HOME
  Write-Host "Warning: THREEBOT_HOME still works, but is going away: use KINBOT_HOME."
}
$HomeDir = if ($env:KINBOT_HOME) { $env:KINBOT_HOME } else { $DefaultHome }
$BinDir = if ($env:KINBOT_INSTALL_BIN_DIR) { $env:KINBOT_INSTALL_BIN_DIR } else { Join-Path $env:USERPROFILE ".local\bin" }
$BaseUrl = if ($env:KINBOT_RELEASE_BASE_URL) { $env:KINBOT_RELEASE_BASE_URL } else { "https://github.com/$Repo/releases/download" }

function Say($msg) { Write-Host $msg }
function Die($msg) { Write-Error "kinbot install: $msg"; exit 1 } # fork

# fork: an install from before the rename keeps its data in %USERPROFILE%\.threebot. It moves to .kinbot with one rename (never a
# copy), and .threebot stays as a junction to it: T3 Code's projects still name the bots by that path. `kinbot` runs the same step
# again (server/fork-home-migration.mts), so a run cut here is finished there. Both folders with data: nothing is touched.
if ($HomeDir -eq $DefaultHome -and (Test-Path $LegacyHome) -and -not ((Get-Item $LegacyHome -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  $newEmpty = (-not (Test-Path $DefaultHome)) -or (-not (Get-ChildItem -Force $DefaultHome | Select-Object -First 1))
  if (-not $newEmpty) { Die "There is data in $LegacyHome and in $DefaultHome. Kinbot won't choose between them or merge them. To keep $DefaultHome rename $LegacyHome; to keep $LegacyHome rename $DefaultHome and set KINBOT_HOME=$LegacyHome." }
  if (Test-Path $DefaultHome) { Remove-Item $DefaultHome }
  # The mark goes in first, so it is inside the new folder: it tells a cut move (which gets its junction) from a fresh install.
  Set-Content -Path (Join-Path $LegacyHome ".moving-from-threebot") -Value (Get-Date).ToString("o") -Encoding ASCII
  Rename-Item $LegacyHome ".kinbot"
  cmd /c "mklink /J `"$LegacyHome`" `"$DefaultHome`"" | Out-Null
  Say "Moved $LegacyHome to $DefaultHome (and left $LegacyHome as a junction to it)."
}

# fork: the runtime that runs Kinbot: KINBOT_RUNTIME (`$env:KINBOT_RUNTIME = "node"; irm <url> | iex`), then the one an
# earlier install chose on purpose (%KINBOT_HOME%\runtime-choice, so running this again keeps it), else bun
# (docs/design/BUN.md, slices 5 and 7).
$Runtime = "$env:KINBOT_RUNTIME".Trim().ToLower()
if ($Runtime -and $Runtime -ne "node" -and $Runtime -ne "bun") { Die "Unknown runtime `"$env:KINBOT_RUNTIME`" in KINBOT_RUNTIME. Use node or bun." }
$RuntimeAsked = [bool]$Runtime
$ChoiceFile = Join-Path $HomeDir "runtime-choice"
if (-not $Runtime) {
  $chosen = if (Test-Path $ChoiceFile) { (Get-Content -Raw $ChoiceFile).Trim().ToLower() } else { "" }
  $Runtime = if ($chosen -eq "node") { "node" } else { "bun" }
}
# fork: with Bun as the runtime Node isn't needed at all, and Bun has to be one Kinbot was measured on.
if ($Runtime -eq "bun") {
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { Die "Bun 1.4.4 or newer is required to run Kinbot: https://bun.sh" }
  $bunVer = (bun --version).Trim()
  # fork: a prerelease of 1.4.4 (1.4.4-canary) comes before 1.4.4, as install.sh counts it.
  $bunBase = [version]($bunVer -replace '[-+].*$', '')
  if ($bunBase -lt [version]"1.4.4" -or ($bunBase -eq [version]"1.4.4" -and $bunVer -match '^[^+]*-')) { Die "Bun 1.4.4 or newer is required to run Kinbot; this is $bunVer" }
}

# Node check
if ($Runtime -eq "node") {
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die "Node.js 22.18 or newer is required: https://nodejs.org" }
$nodeVer = (node -e "process.stdout.write(process.versions.node)").Trim()
$parts = $nodeVer.Split(".")
if ([int]$parts[0] -lt 22 -or ([int]$parts[0] -eq 22 -and [int]$parts[1] -lt 18)) { Die "Node.js 22.18 or newer is required; this is v$nodeVer" }
}
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { Die "Bun is required to install the server dependencies: https://bun.sh" }
if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { Die "tar is required (ships with Windows 10+)" }

$Version = $env:KINBOT_VERSION
$tmp = New-Item -ItemType Directory -Path (Join-Path $env:TEMP "kinbot-install-$(Get-Random)")
try {
  if (-not $Version) {
    $latest = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -UseBasicParsing
    $Version = ($latest.tag_name -replace '^v','')
  }
  if (-not $Version) { Die "couldn't read the latest release" }
  $Version = $Version.TrimStart("v")
  $archive = "kinbot-$Version.tar.gz"
  Say "Downloading Kinbot $Version" # fork
  try {
    Invoke-WebRequest -Uri "$BaseUrl/v$Version/$archive" -OutFile (Join-Path $tmp $archive) -UseBasicParsing
  } catch {
    # releases up to 0.2.0 call it threebot-<version>.tar.gz
    $archive = "threebot-$Version.tar.gz"
    Invoke-WebRequest -Uri "$BaseUrl/v$Version/$archive" -OutFile (Join-Path $tmp $archive) -UseBasicParsing
  }
  Invoke-WebRequest -Uri "$BaseUrl/v$Version/SHA256SUMS" -OutFile (Join-Path $tmp "SHA256SUMS") -UseBasicParsing

  $expectedLine = (Get-Content (Join-Path $tmp "SHA256SUMS")) | Where-Object { $_ -match [regex]::Escape($archive) } | Select-Object -First 1
  if (-not $expectedLine) { Die "SHA256SUMS has no entry for $archive" }
  $expected = ($expectedLine -split '\s+')[0]
  $actual = (Get-FileHash (Join-Path $tmp $archive) -Algorithm SHA256).Hash.ToLower()
  if ($expected.ToLower() -ne $actual) { Die "checksum mismatch for $archive (expected $expected, got $actual)" }

  $versions = Join-Path $HomeDir "runtime\versions"
  $target = Join-Path $versions $Version
  New-Item -ItemType Directory -Force -Path $versions | Out-Null
  if (-not (Test-Path (Join-Path $target ".install-complete"))) {
    $staging = New-Item -ItemType Directory -Path (Join-Path $versions ".staging-$(Get-Random)")
    tar -xzf (Join-Path $tmp $archive) -C $staging --strip-components=1
    if ($LASTEXITCODE -ne 0) { throw "Release extraction failed" }
    Say "Installing server dependencies"
    Push-Location (Join-Path $staging "server")
    try {
      bun install --frozen-lockfile --production --silent
      if ($LASTEXITCODE -ne 0) { throw "Server dependency installation failed" }
    } finally { Pop-Location }
    (Get-Date) | Out-File (Join-Path $staging ".install-complete")
    if (Test-Path $target) { Remove-Item -Recurse -Force $target }
    Rename-Item $staging $target
  }

  $runtime = Join-Path $HomeDir "runtime"
  $current = Join-Path $runtime "current"
  if (Test-Path $current) {
    $prev = (Get-Item $current).Target
    if ($prev -and $prev -ne $target) {
      $previous = Join-Path $runtime "previous"
      if (Test-Path $previous) { Remove-Item -Force $previous }
      cmd /c "mklink /J `"$previous`" `"$prev`"" | Out-Null
    }
  }
  if (Test-Path $current) { Remove-Item -Force $current }
  cmd /c "mklink /J `"$current`" `"$target`"" | Out-Null

  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  # fork: a runtime asked for on purpose is written down where the service reads it, so the move to Bun never undoes it
  # (Bun is only written over an earlier choice).
  if ($RuntimeAsked -and ($Runtime -eq "node" -or (Test-Path $ChoiceFile))) {
    New-Item -ItemType Directory -Force -Path $HomeDir | Out-Null
    Set-Content -Path $ChoiceFile -Value $Runtime -Encoding ASCII
  }
  # fork: an install that ran on Node before gets Bun now: say so, and how to stay.
  $earlier = Join-Path $BinDir "kinbot.cmd"
  $MovedToBun = ($Runtime -eq "bun") -and (Test-Path $earlier) -and -not (Select-String -Path $earlier -Pattern "--no-env-file" -SimpleMatch -Quiet)
  # fork: the runtime's own PATH entry, never the versioned folder it resolves to.
  if ($Runtime -eq "bun") { $bunExe = (Get-Command bun).Source } else { $nodeExe = (Get-Command node).Source }
  # fork: `kinbot` is the command; `threebot` stays as an alias so older scripts keep working, and says it is going away.
  foreach ($cmd in @("kinbot", "threebot")) {
    $launcher = Join-Path $BinDir "$cmd.cmd"
    $note = if ($cmd -eq "threebot") { "echo threebot: the command is now called kinbot; this name is going away. Running kinbot... 1>&2`r`n" } else { "" }
    # fork: Bun gets --no-env-file (it would read the .env files of whatever folder the command runs in; Node never did).
    # No KINBOT_RUNTIME: Bun is the default anyway, and setting it would beat a Node chosen in .env or runtime-choice.
    if ($Runtime -eq "bun") {
      @"
@echo off
set KINBOT_HOME=$HomeDir
"$bunExe" --no-env-file "%KINBOT_HOME%\runtime\current\server\cli.mjs" %*
"@ | Out-File -Encoding ASCII $launcher
    } else {
    @"
@echo off
set KINBOT_HOME=$HomeDir
"$nodeExe" "%KINBOT_HOME%\runtime\current\server\cli.mjs" %*
"@ | Out-File -Encoding ASCII $launcher
    }
    if ($note) { # the alias says it is going away, before it runs the same program
      (Get-Content -Raw $launcher) -replace '^@echo off\r?\n', "@echo off`r`n$note" | Out-File -Encoding ASCII -NoNewline $launcher
    }
  }
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (($userPath -split ';') -notcontains $BinDir) {
    [Environment]::SetEnvironmentVariable("Path", "$BinDir;$userPath", "User")
  }
  if (($env:Path -split ';') -notcontains $BinDir) { $env:Path = "$BinDir;$env:Path" }
  Say ""
  Say "Kinbot $Version is installed." # fork
  if ($MovedToBun) { Say "It ran on Node.js before and runs on Bun now. To stay on Node.js: `$env:KINBOT_RUNTIME = `"node`", then run this again." } # fork
  Say "Next: run `kinbot up` to connect it to T3 Code and start it in the background." # fork
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}