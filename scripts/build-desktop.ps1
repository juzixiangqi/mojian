# Build Windows desktop artifacts: frontend -> backend sidecar -> NSIS installer.
# Output: release/Mojian-<version>-x64.exe (installer)
#         release/win-unpacked/Mojian.exe (run directly)
# Signing/notarization is skipped when no certificate exists and never blocks the build.
$ErrorActionPreference = 'Continue'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# The frontend must point at the local backend used by the desktop shell.
$env:VITE_API_BASE = 'http://127.0.0.1:8600'
npm run build
if ($LASTEXITCODE -ne 0) { throw "Frontend build failed (exit=$LASTEXITCODE)" }

& (Join-Path $PSScriptRoot 'build-backend.ps1')
if ($LASTEXITCODE -ne 0) { throw "Backend build failed (exit=$LASTEXITCODE)" }

if (-not $env:CSC_IDENTITY_AUTO_DISCOVERY) { $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false' }
if (-not $env:ELECTRON_MIRROR) { $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/' }
if (-not $env:ELECTRON_BUILDER_BINARIES_MIRROR) {
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
}

npx electron-builder --win nsis --publish never
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed (exit=$LASTEXITCODE)" }

Write-Host 'Desktop build done: release/Mojian-<version>-x64.exe'
