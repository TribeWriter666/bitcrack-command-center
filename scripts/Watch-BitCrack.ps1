param(
    [string]$LogFile
)

$ErrorActionPreference = "SilentlyContinue"
$script:RunStartByLog = @{}
$script:PrevTotalByLog = @{}
$script:PrevSampleTimeByLog = @{}

function Convert-HexToBigInteger([string]$HexValue) {
    if (-not $HexValue) {
        return $null
    }

    try {
        return [System.Numerics.BigInteger]::Parse(("00" + $HexValue.Trim()), [System.Globalization.NumberStyles]::HexNumber)
    } catch {
        return $null
    }
}

function Resolve-PathFromRunContext([string]$RepoRoot, [string]$PathValue) {
    if (-not $PathValue) {
        return $null
    }

    $candidate = $PathValue.Trim()
    if (-not $candidate) {
        return $null
    }

    if ([System.IO.Path]::IsPathRooted($candidate)) {
        return $candidate
    }

    return Join-Path $RepoRoot $candidate
}

function Convert-BigIntegerToHex([System.Numerics.BigInteger]$Value) {
    if ($Value -lt [System.Numerics.BigInteger]::Zero) {
        return "0"
    }

    $hex = $Value.ToString("X")
    if ($hex.Length -lt 64) {
        return $hex.PadLeft(64, '0')
    }

    return $hex
}

function Get-RunStartHexFromLog([string]$LogFile) {
    if (-not $LogFile -or -not (Test-Path $LogFile)) {
        return $null
    }

    if ($script:RunStartByLog.ContainsKey($LogFile)) {
        return $script:RunStartByLog[$LogFile]
    }

    $line = Select-String -Path $LogFile -Pattern "Starting at:\s*([0-9A-Fa-f]+)" | Select-Object -Last 1
    if ($line -and $line.Matches.Count -gt 0) {
        $startHex = $line.Matches[0].Groups[1].Value.Trim()
        $script:RunStartByLog[$LogFile] = $startHex
        return $startHex
    }

    return $null
}

function Get-LatestTotalFromLog([string]$LogFile) {
    if (-not $LogFile -or -not (Test-Path $LogFile)) {
        return $null
    }

    $tail = Get-Content -Path $LogFile -Tail 400
    $totalRaw = $null
    foreach ($line in $tail) {
        if ($line -match "\(([0-9,]+)\s+total\)") {
            $totalRaw = $matches[1]
        }
    }

    if (-not $totalRaw) {
        return $null
    }

    $digits = $totalRaw -replace ",", ""
    try {
        return [System.Numerics.BigInteger]::Parse($digits, [System.Globalization.NumberStyles]::Integer)
    } catch {
        return $null
    }
}

function Resolve-ActiveLogFile([string]$RepoRoot, [string]$ExplicitLog) {
    if ($ExplicitLog) {
        return (Resolve-PathFromRunContext -RepoRoot $RepoRoot -PathValue $ExplicitLog)
    }

    $stateFile = Join-Path $RepoRoot ".state\active-log.txt"
    if (Test-Path $stateFile) {
        $active = (Get-Content -Path $stateFile -Raw).Trim()
        if ($active) {
            return (Resolve-PathFromRunContext -RepoRoot $RepoRoot -PathValue $active)
        }
    }

    $logsDir = Join-Path $RepoRoot "logs"
    if (Test-Path $logsDir) {
        $latestLog = Get-ChildItem -Path $logsDir -Filter "bitcrack-*.log" -File |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        if ($latestLog) {
            return $latestLog.FullName
        }
    }

    return $null
}

function Resolve-CheckpointFile([string]$RepoRoot, [string]$CurrentLogFile) {
    if ($CurrentLogFile -and (Test-Path $CurrentLogFile)) {
        $loadingLine = Select-String -Path $CurrentLogFile -Pattern "Loading '([^']+\.ckpt)'" | Select-Object -Last 1
        if ($loadingLine -and $loadingLine.Matches.Count -gt 0) {
            $checkpointFromLog = $loadingLine.Matches[0].Groups[1].Value.Trim()
            $resolvedFromLog = Resolve-PathFromRunContext -RepoRoot $RepoRoot -PathValue $checkpointFromLog
            if ($resolvedFromLog -and (Test-Path $resolvedFromLog)) {
                return $resolvedFromLog
            }
        }
    }

    $checkpointsDir = Join-Path $RepoRoot "checkpoints"
    if (Test-Path $checkpointsDir) {
        $latestCkpt = Get-ChildItem -Path $checkpointsDir -Filter "*.ckpt" -File |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        if ($latestCkpt) {
            return $latestCkpt.FullName
        }
    }

    return $null
}

function Get-KeyspaceProgress([string]$CheckpointFile, [string]$CurrentLogFile) {
    if (-not $CheckpointFile -or -not (Test-Path $CheckpointFile)) {
        return $null
    }

    $map = @{}
    foreach ($line in (Get-Content -Path $CheckpointFile)) {
        if ($line -match "^\s*([^=]+)=(.+)\s*$") {
            $key = $matches[1].Trim().ToLowerInvariant()
            $value = $matches[2].Trim()
            $map[$key] = $value
        }
    }

    if (-not ($map.ContainsKey("start") -and $map.ContainsKey("next") -and $map.ContainsKey("end"))) {
        return $null
    }

    $start = Convert-HexToBigInteger $map["start"]
    $next = Convert-HexToBigInteger $map["next"]
    $end = Convert-HexToBigInteger $map["end"]
    if ($null -eq $start -or $null -eq $next -or $null -eq $end) {
        return $null
    }

    $range = $end - $start + [System.Numerics.BigInteger]::One
    if ($range -le [System.Numerics.BigInteger]::Zero) {
        return $null
    }

    $current = $next
    $currentHex = $map["next"]
    $currentSource = "checkpoint"
    $latestTotalValue = $null
    $deltaKeys = $null
    $deltaSeconds = $null
    $sampleTime = Get-Date

    $runStartHex = Get-RunStartHexFromLog -LogFile $CurrentLogFile
    $latestTotal = Get-LatestTotalFromLog -LogFile $CurrentLogFile
    if ($runStartHex -and $null -ne $latestTotal) {
        $latestTotalValue = $latestTotal
        $runStart = Convert-HexToBigInteger $runStartHex
        if ($null -ne $runStart) {
            $estimatedCurrent = $runStart + $latestTotal
            if ($estimatedCurrent -lt $start) {
                $estimatedCurrent = $start
            }
            if ($estimatedCurrent -gt $end) {
                $estimatedCurrent = $end
            }

            $current = $estimatedCurrent
            $currentHex = Convert-BigIntegerToHex $current
            $currentSource = "live"
        }

        if ($script:PrevTotalByLog.ContainsKey($CurrentLogFile) -and $script:PrevSampleTimeByLog.ContainsKey($CurrentLogFile)) {
            $prevTotal = $script:PrevTotalByLog[$CurrentLogFile]
            $prevTime = $script:PrevSampleTimeByLog[$CurrentLogFile]
            $deltaKeys = $latestTotal - $prevTotal
            $deltaSeconds = ($sampleTime - $prevTime).TotalSeconds
            if ($deltaKeys -lt [System.Numerics.BigInteger]::Zero) {
                $deltaKeys = [System.Numerics.BigInteger]::Zero
            }
        }

        $script:PrevTotalByLog[$CurrentLogFile] = $latestTotal
        $script:PrevSampleTimeByLog[$CurrentLogFile] = $sampleTime
    }

    $advanced = $current - $start
    if ($advanced -lt [System.Numerics.BigInteger]::Zero) {
        $advanced = [System.Numerics.BigInteger]::Zero
    }
    if ($advanced -gt $range) {
        $advanced = $range
    }

    $progressPercent = ([double]$advanced * 100.0) / [double]$range
    $advancedHex = Convert-BigIntegerToHex $advanced
    $checkpointName = [System.IO.Path]::GetFileNameWithoutExtension($CheckpointFile)
    $globalPercent = $null
    if ($checkpointName -match "run-(\d+)pct") {
        $startDigits = $matches[1]
        $startPercent = $null
        if ($startDigits.Length -eq 3) {
            $startPercent = [double]::Parse(($startDigits.Substring(0, 2) + "." + $startDigits.Substring(2, 1)), [System.Globalization.CultureInfo]::InvariantCulture)
        } elseif ($startDigits.Length -le 2) {
            $startPercent = [double]::Parse($startDigits, [System.Globalization.CultureInfo]::InvariantCulture)
        }

        if ($null -ne $startPercent -and $startPercent -ge 0.0 -and $startPercent -le 100.0) {
            $globalPercent = $startPercent + ((100.0 - $startPercent) * ($progressPercent / 100.0))
        }
    }

    return [PSCustomObject]@{
        StartHex = $map["start"]
        NextHex = $map["next"]
        CurrentHex = $currentHex
        CurrentSource = $currentSource
        CurrentTail = $currentHex.Substring([Math]::Max(0, $currentHex.Length - 16))
        AdvancedHex = $advancedHex
        LatestTotal = $latestTotalValue
        DeltaKeys = $deltaKeys
        DeltaSeconds = $deltaSeconds
        EndHex = $map["end"]
        ProgressPercent = $progressPercent
        GlobalPercent = $globalPercent
    }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$currentLogFile = $null

while ($true) {
    $resolvedLogFile = Resolve-ActiveLogFile -RepoRoot $repoRoot -ExplicitLog $LogFile
    if ($resolvedLogFile -ne $currentLogFile) {
        $currentLogFile = $resolvedLogFile
    }

    Clear-Host
    Write-Host "BitCrack Live Dashboard" -ForegroundColor Cyan
    Write-Host ("Time: " + (Get-Date))
    if ($currentLogFile) {
        Write-Host ("Log: " + $currentLogFile)
    } else {
        Write-Host "Log: waiting for active log selection..."
    }

    $checkpointFile = Resolve-CheckpointFile -RepoRoot $repoRoot -CurrentLogFile $currentLogFile
    if ($checkpointFile) {
        Write-Host ("Checkpoint: " + $checkpointFile)
    }

    $gpu = nvidia-smi --query-gpu=name,utilization.gpu,temperature.gpu,power.draw,memory.used,memory.total --format=csv,noheader 2>$null
    if ($gpu) {
        Write-Host ""
        Write-Host "GPU:"
        Write-Host ("  " + $gpu)
    }

    $progress = Get-KeyspaceProgress -CheckpointFile $checkpointFile -CurrentLogFile $currentLogFile
    Write-Host ""
    Write-Host "Keyspace progress:"
    if ($progress) {
        Write-Host ("  In-range: " + $progress.ProgressPercent.ToString("N8") + "%")
        if ($null -ne $progress.GlobalPercent) {
            Write-Host ("  Overall:  " + $progress.GlobalPercent.ToString("N8") + "%")
        }
        if ($progress.CurrentSource -eq "live") {
            Write-Host ("  Current:  " + $progress.CurrentHex + " (live)")
        } else {
            Write-Host ("  Current:  " + $progress.CurrentHex + " (checkpoint)")
        }
        Write-Host ("  Tail:     ..." + $progress.CurrentTail)
        Write-Host ("  Offset:   +" + $progress.AdvancedHex)
        if ($null -ne $progress.LatestTotal) {
            Write-Host ("  Total:    " + [string]$progress.LatestTotal + " keys")
        }
        if ($null -ne $progress.DeltaKeys -and $null -ne $progress.DeltaSeconds -and $progress.DeltaSeconds -gt 0) {
            $keysPerSecond = [double]$progress.DeltaKeys / [double]$progress.DeltaSeconds
            Write-Host ("  +Since:   +" + [string]$progress.DeltaKeys + " keys")
            Write-Host ("  Rate:     " + ($keysPerSecond / 1000000.0).ToString("N2") + " MKey/s")
        }
        Write-Host ("  Start:    " + $progress.StartHex)
        Write-Host ("  End:      " + $progress.EndHex)
    } else {
        Write-Host "  Waiting for checkpoint data..."
    }

    Write-Host ""
    Write-Host "Latest solver output:"
    if ($currentLogFile -and (Test-Path $currentLogFile)) {
        Get-Content -Path $currentLogFile -Tail 12
    } else {
        Write-Host "  No log output yet..."
    }

    Start-Sleep -Seconds 2
}
