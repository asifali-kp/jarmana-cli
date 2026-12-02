# Jarmana installer for Windows (PowerShell 5.1 or 7).
#
#   powershell -ExecutionPolicy Bypass -File install.ps1                 install from this folder / the jarmana-*.tgz here
#   powershell -ExecutionPolicy Bypass -File install.ps1 C:\path\jarmana-0.3.0.tgz
#   (or double-click install.cmd)
#
# Installs Node.js 20+ if needed, installs the `jarmana` command, then installs
# Claude Code and Antigravity CLI (`agy`). Jarmana does not run without both.
param([string]$Source = $env:JARMANA_SOURCE)
$ErrorActionPreference = 'Stop'

function Say($m) { Write-Host "> $m" -ForegroundColor Magenta }
function Die($m) { Write-Host "x $m" -ForegroundColor Red; exit 1 }
function Have($c) { [bool](Get-Command $c -ErrorAction SilentlyContinue) }
function Refresh-Path {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$m;$u;$env:Path"
}

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Here) { $Here = (Get-Location).Path }

# -- 1. Node.js 20+ --------------------------------------------------------------
function Node-Ok { (Have node) -and ([int](node -p "process.versions.node.split('.')[0]") -ge 20) }
if (-not (Node-Ok)) {
  Say 'Installing Node.js LTS (Jarmana needs Node 20 or newer)...'
  if (-not (Have winget)) { Die 'winget is not available. Install Node.js 20+ from https://nodejs.org, then run this again.' }
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  Refresh-Path
  if (-not (Node-Ok)) { Die 'Node.js 20+ is still not found. Open a new PowerShell window and run this again.' }
}
Say "Node.js $(node -v)"

# -- 2. The Jarmana package -------------------------------------------------------
if (-not $Source) {
  $tgz = Get-ChildItem -Path $Here, (Join-Path $Here 'dist') -Filter 'jarmana-*.tgz' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($tgz) { $Source = $tgz.FullName }
  elseif (Test-Path (Join-Path $Here 'package.json')) { $Source = $Here }
}
if (-not $Source) { Die 'No Jarmana package found. Run this from the Jarmana folder, or pass the path to jarmana-x.y.z.tgz.' }

$tmp = $null
if (Test-Path $Source -PathType Container) {
  # Pack the folder, so the install is a copy (a folder install would only link to it).
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("jarmana-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  Say "Packing $Source..."
  Push-Location $Source
  try { npm pack --silent --pack-destination $tmp | Out-Null } finally { Pop-Location }
  $Source = (Get-ChildItem $tmp -Filter 'jarmana-*.tgz' | Select-Object -First 1).FullName
}

Say "Installing jarmana from $Source..."
$env:JARMANA_SKIP_SETUP = '1'
npm install -g "$Source"
if ($LASTEXITCODE -ne 0) { Die 'npm install failed (see above).' }
Remove-Item Env:JARMANA_SKIP_SETUP
if ($tmp) { Remove-Item -Recurse -Force $tmp }

$prefix = (npm prefix -g).Trim()
$jarmana = Join-Path $prefix 'jarmana.cmd'
if (-not (Test-Path $jarmana)) { Die "jarmana was installed but $jarmana is missing. Open a new window and run: jarmana setup" }

# -- 3. Claude Code + Antigravity CLI (required) ------------------------------------
& $jarmana setup
if ($LASTEXITCODE -ne 0) { Die 'Setup did not finish (see above). Fix it, then run: jarmana setup' }

Say 'Done. Open a new terminal (Windows Terminal is best: mouse clicks work there), go to a project folder and type: jarmana'
