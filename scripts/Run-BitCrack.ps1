param(
    [Parameter(Mandatory = $true)]
    [string]$TargetFile,

    [Parameter(Mandatory = $true)]
    [string]$Keyspace,

    [int]$Device = 0,
    [int]$Blocks = 160,
    [int]$Threads = 256,
    [int]$Points = 256,
    [ValidateSet("compressed", "uncompressed", "both")]
    [string]$Compression = "compressed",
    [string]$CheckpointFile = ".\checkpoints\run.ckpt",
    [string]$OutFile = ".\results\found_keys.txt",
    [switch]$Dashboard,
    [switch]$AllowConcurrent,
    [switch]$StopExisting
)

$ErrorActionPreference = "Stop"
if ($PSVersionTable.PSVersion.Major -ge 7) {
    $PSNativeCommandUseErrorActionPreference = $false
}

function Resolve-BitCrackBinary([string]$Root) {
    $candidates = @(
        (Join-Path $Root "x64\Release\cuBitCrack.exe"),
        (Join-Path $Root "KeyFinder\x64\Release\cuBitCrack.exe"),
        (Join-Path $Root "Release\cuBitCrack.exe")
    )

    return $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

function Get-ActiveBitCrackProcessCount() {
    try {
        $lines = & nvidia-smi --query-compute-apps=process_name --format=csv,noheader 2>$null
        if (-not $lines) {
            return 0
        }
        return @($lines | Where-Object { $_ -match "cuBitCrack\.exe" }).Count
    } catch {
        return 0
    }
}

function ConvertTo-CmdArg([string]$Value) {
    if ($null -eq $Value) {
        return '""'
    }
    if ($Value -notmatch '[\s"]') {
        return $Value
    }
    $escaped = $Value -replace '"', '\"'
    return '"' + $escaped + '"'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$bin = Resolve-BitCrackBinary -Root $repoRoot
if (-not $bin) {
    throw "cuBitCrack.exe not found. Run .\scripts\Setup-BitCrack.ps1 first."
}

if (-not (Test-Path $TargetFile)) {
    throw "Target file not found: $TargetFile"
}

if ($Threads % 32 -ne 0) {
    throw "Threads must be a multiple of 32."
}

$existingCount = Get-ActiveBitCrackProcessCount
if ($existingCount -gt 0) {
    if ($StopExisting) {
        Stop-Process -Name cuBitCrack -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
        $existingCount = Get-ActiveBitCrackProcessCount
    }

    if ($existingCount -gt 0 -and -not $AllowConcurrent) {
        throw "Another cuBitCrack process is already running. Use -StopExisting to replace it or -AllowConcurrent to run multiple (not recommended)."
    }
}

New-Item -ItemType Directory -Force -Path ".\logs" | Out-Null
New-Item -ItemType Directory -Force -Path ".\.state" | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $CheckpointFile) | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$logPath = ".\logs\bitcrack-$timestamp.log"
$activeLogStateFile = ".\.state\active-log.txt"
$activeCheckpointStateFile = ".\.state\active-checkpoint.txt"
Set-Content -Path $activeLogStateFile -Value $logPath
Set-Content -Path $activeCheckpointStateFile -Value $CheckpointFile

Write-Host ""
Write-Host "Running BitCrack with settings:" -ForegroundColor Cyan
Write-Host "  Binary:      $bin"
Write-Host "  Target file: $TargetFile"
Write-Host "  Keyspace:    $Keyspace"
Write-Host "  Device:      $Device"
Write-Host "  Blocks:      $Blocks"
Write-Host "  Threads:     $Threads"
Write-Host "  Points:      $Points"
Write-Host "  Compression: $Compression"
Write-Host "  Checkpoint:  $CheckpointFile"
Write-Host "  Result file: $OutFile"
Write-Host "  Log file:    $logPath"

if ($Dashboard) {
    $dashboardScriptPath = Join-Path $PSScriptRoot "Watch-BitCrack.ps1"
    if (Test-Path $dashboardScriptPath) {
        Start-Process powershell -ArgumentList @(
            "-NoExit",
            "-ExecutionPolicy", "Bypass",
            "-File", "`"$dashboardScriptPath`""
        ) | Out-Null
    }
}

$bitcrackArgs = @(
    "-i", $TargetFile,
    "-o", $OutFile,
    "--keyspace", $Keyspace,
    "-d", "$Device",
    "-b", "$Blocks",
    "-t", "$Threads",
    "-p", "$Points",
    "--compression", $Compression,
    "--continue", $CheckpointFile
)

$oldErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$cmdArgs = @($bitcrackArgs | ForEach-Object { ConvertTo-CmdArg $_ }) -join " "
$cmdLine = "$(ConvertTo-CmdArg $bin) $cmdArgs 2>&1"
& cmd /c $cmdLine | Tee-Object -FilePath $logPath
$exitCode = $LASTEXITCODE
$ErrorActionPreference = $oldErrorActionPreference
exit $exitCode
