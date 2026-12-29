function Test-VoicevoxReady {
    $request = [System.Net.WebRequest]::Create('http://127.0.0.1:50021/version')
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 1000
    $request.ReadWriteTimeout = 1000
    try {
        $response = $request.GetResponse()
        try {
            if ($response.StatusCode -ne 200) { return $false }
            $reader = [System.IO.StreamReader]::new($response.GetResponseStream())
            $version = $reader.ReadLine() | ConvertFrom-Json -ErrorAction Stop
            return ($version -is [string] -and $version -match '^\d+\.\d+\.\d+')
        } finally {
            $response.Dispose()
        }
    } catch {
        return $false
    }
}

function Test-VoicevoxPortInUse {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $client.Connect('127.0.0.1', 50021)
        return $true
    } catch [System.Net.Sockets.SocketException] {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Start-VoxCutVoicevox {
    if (Test-VoicevoxReady) {
        Write-Host '[VOICEVOX] Using the running engine on 127.0.0.1:50021.'
        return
    }

    if (Test-VoicevoxPortInUse) {
        Write-Warning '[VOICEVOX] Port 50021 is busy. Retry in the VOICEVOX panel when the engine is ready.'
        return
    }

    $engine = $null
    foreach ($root in @($env:ProgramFiles, "$env:LOCALAPPDATA\Programs")) {
        $path = Join-Path $root 'VOICEVOX\vv-engine\run.exe'
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $engine = $path
            break
        }
    }
    if (-not $engine) {
        Write-Warning '[VOICEVOX] Engine not found. Start VOICEVOX manually and reconnect in the panel.'
        return
    }

    try {
        Write-Host '[VOICEVOX] Starting local engine...'
        $process = Start-Process -FilePath $engine -WorkingDirectory (Split-Path $engine) `
            -ArgumentList '--host', '127.0.0.1', '--port', '50021' `
            -WindowStyle Hidden -PassThru -ErrorAction Stop
        $timer = [System.Diagnostics.Stopwatch]::StartNew()
        while ($timer.Elapsed.TotalSeconds -lt 30) {
            if (Test-VoicevoxReady) {
                Write-Host '[VOICEVOX] Engine ready.'
                return
            }
            if ($process.HasExited) { break }
            Start-Sleep -Milliseconds 500
        }
        Write-Warning '[VOICEVOX] Engine did not become ready. Check VOICEVOX and reconnect in the panel.'
    } catch {
        Write-Warning '[VOICEVOX] Unable to start the engine. Start VOICEVOX manually and reconnect in the panel.'
    }
}
