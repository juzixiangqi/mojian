# Build the desktop backend sidecar with PyInstaller (onedir).
# Output: build/backend/mojian-server/mojian-server.exe
# Python deps are managed by uv, pinned to 3.11 (same as server/.python-version).
$ErrorActionPreference = 'Continue'

$root = Split-Path -Parent $PSScriptRoot
$server = Join-Path $root 'server'
$build = Join-Path $root 'build'
$dist = Join-Path $build 'backend'
$work = Join-Path $build 'pyinstaller\work'
$spec = Join-Path $build 'pyinstaller'

New-Item -ItemType Directory -Force $work | Out-Null
New-Item -ItemType Directory -Force $spec | Out-Null

Push-Location $server
try {
    uv run --python 3.11 --with pyinstaller pyinstaller `
        --noconfirm --clean --onedir `
        --name mojian-server `
        --distpath $dist `
        --workpath $work `
        --specpath $spec `
        --collect-all fastembed `
        --collect-all onnxruntime `
        --collect-all sqlite_vec `
        --collect-all jieba `
        --collect-all pypinyin `
        --collect-all charset_normalizer `
        --collect-all python_multipart `
        --collect-submodules uvicorn `
        --collect-all httptools `
        --collect-all watchfiles `
        --collect-all websockets `
        desktop_entry.py
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed (exit=$LASTEXITCODE)" }
} finally {
    Pop-Location
}

Write-Host "Backend build done: $dist\mojian-server\mojian-server.exe"
