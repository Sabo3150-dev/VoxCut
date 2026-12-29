param([switch]$BuildOnly)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$nativeDeps = Join-Path $repoRoot 'src-tauri\ffmpeg-static'
$localNodeRoot = Join-Path $repoRoot 'scratch\node22'
$localNode = Get-ChildItem -LiteralPath $localNodeRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'node-v22.*-win-x64' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'node.exe')) } |
    Sort-Object Name -Descending | Select-Object -First 1

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) { throw 'Install Visual Studio Build Tools with the Desktop development with C++ workload.' }
$vsRoot = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsRoot) { throw 'Visual Studio C++ Build Tools were not found.' }

$devCmd = Join-Path $vsRoot 'Common7\Tools\VsDevCmd.bat'
$msvcEnvironment = & cmd.exe /d /c "call `"$devCmd`" -no_logo -arch=x64 -host_arch=x64 >nul && set"
if ($LASTEXITCODE -ne 0) { throw 'Unable to initialize the Visual Studio build environment.' }
foreach ($line in $msvcEnvironment) {
    if ($line -match '^([^=]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}

if ($localNode) { $env:Path = "$($localNode.FullName);$env:Path" }
if ((& node --version) -notmatch '^v22\.') { throw 'Node.js 22 is required. Use Node.js 22 in PATH or the portable Node.js 22 under scratch/node22.' }

$vsCmake = Join-Path $vsRoot 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin'
if (-not (Get-Command cmake.exe -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath (Join-Path $vsCmake 'cmake.exe'))) {
    $env:Path = "$vsCmake;$env:Path"
}

if (-not $env:VCPKG_ROOT) { $env:VCPKG_ROOT = Join-Path $nativeDeps 'vcpkg' }
if (-not $env:VCPKGRS_TRIPLET) { $env:VCPKGRS_TRIPLET = 'x64-windows-static-md' }
if (-not $env:FFMPEG_DIR) {
    $localRelease = Join-Path $nativeDeps 'release'
    if (Test-Path -LiteralPath (Join-Path $localRelease 'lib\avcodec.lib')) {
        $env:FFMPEG_DIR = $localRelease
    } else {
        $env:FFMPEG_DIR = Join-Path $env:VCPKG_ROOT "installed\$env:VCPKGRS_TRIPLET"
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $env:FFMPEG_DIR 'include\libavcodec\avcodec.h'))) {
    throw 'FFmpeg development libraries are missing. Install ffmpeg[core,avcodec,avdevice,avfilter,avformat,swresample,swscale]:x64-windows-static-md with vcpkg.'
}
$env:PKG_CONFIG_PATH = Join-Path $env:FFMPEG_DIR 'lib\pkgconfig'

if (-not $env:LIBCLANG_PATH) {
    $localLibclang = Join-Path $nativeDeps 'python-tools\clang\native'
    if (Test-Path -LiteralPath (Join-Path $localLibclang 'libclang.dll')) {
        $env:LIBCLANG_PATH = $localLibclang
    } else {
        $env:LIBCLANG_PATH = Join-Path $env:ProgramFiles 'LLVM\bin'
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $env:LIBCLANG_PATH 'libclang.dll'))) { throw 'libclang.dll is missing. Install LLVM or set LIBCLANG_PATH.' }

$compiler = (Get-Command cl.exe -ErrorAction Stop).Source
$env:CMAKE_C_COMPILER = $compiler
$env:CMAKE_CXX_COMPILER = $compiler
$env:CMAKE_ASM_COMPILER = $compiler

Push-Location $repoRoot
try {
    if ($BuildOnly) {
        & npm run ensure:sidecars
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        & npm run build
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        & cargo build --locked --manifest-path src-tauri/Cargo.toml --features custom-protocol,perf-driver
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } else {
        . (Join-Path $PSScriptRoot 'voicevox-dev.ps1')
        Start-VoxCutVoicevox
        & npm run tauri dev
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
} finally {
    Pop-Location
}
