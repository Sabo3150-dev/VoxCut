# Run with powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/voicevox-dev.test.ps1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'voicevox-dev.ps1')

$script:starts = 0
$script:ready = $true
$script:busy = $false
$script:installed = $true
function Test-VoicevoxReady { return $script:ready }
function Test-VoicevoxPortInUse { return $script:busy }
function Test-Path { return $script:installed }
function Start-Process {
    param($FilePath, $WorkingDirectory, $ArgumentList, $WindowStyle, [switch]$PassThru, $ErrorAction)
    if ($FilePath -ne "$env:ProgramFiles\VOICEVOX\vv-engine\run.exe" -or
        $WorkingDirectory -ne "$env:ProgramFiles\VOICEVOX\vv-engine" -or
        ($ArgumentList -join ' ') -ne '--host 127.0.0.1 --port 50021') {
        throw 'Unexpected engine invocation'
    }
    $script:starts++
    $script:ready = $true
    return [pscustomobject]@{ HasExited = $false }
}

Start-VoxCutVoicevox
if ($script:starts -ne 0) { throw 'Running engine was duplicated' }
$script:ready = $false
$script:busy = $true
Start-VoxCutVoicevox
if ($script:starts -ne 0) { throw 'Tried to claim an occupied port' }
$script:busy = $false
$script:installed = $false
Start-VoxCutVoicevox
if ($script:starts -ne 0) { throw 'Tried to launch a missing executable' }
$script:installed = $true
Start-VoxCutVoicevox
Start-VoxCutVoicevox
if ($script:starts -ne 1) { throw 'Expected one engine launch across two sessions' }
Write-Host 'VOICEVOX launcher tests passed.'
