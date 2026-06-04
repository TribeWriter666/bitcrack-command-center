param(
    [Parameter(Mandatory = $true)]
    [string]$TargetFile,

    [int]$Device = 0,
    [int]$SecondsPerTest = 25,
    [string]$Keyspace = "1:+3FFFFFFFF",
    [ValidateSet("compressed", "uncompressed", "both")]
    [string]$Compression = "compressed"
)

$ErrorActionPreference = "Stop"

function Resolve-BitCrackBinary([string]$Root) {
    $candidates = @(
        (Join-Path $Root "x64\Release\cuBitCrack.exe"),
        (Join-Path $Root "KeyFinder\x64\Release\cuBitCrack.exe"),
        (Join-Path $Root "Release\cuBitCrack.exe")
    )
    return $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

function Get-MKeySpeed([string]$Text) {
    $speedMatches = [regex]::Matches($Text, "([0-9]+(?:\.[0-9]+)?)\s*MKey/s")
    if ($speedMatches.Count -eq 0) {
        return 0.0
    }
    return [double]$speedMatches[$speedMatches.Count - 1].Groups[1].Value
}

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if (-not (Test-Path $TargetFile)) {
    throw "Target file not found: $TargetFile"
}

$bin = Resolve-BitCrackBinary -Root $repoRoot
if (-not $bin) {
    throw "cuBitCrack.exe not found. Run .\scripts\Setup-BitCrack.ps1 first."
}

New-Item -ItemType Directory -Force -Path ".\logs" | Out-Null

$combos = @(
    @{ B = 80;  T = 256; P = 128 },
    @{ B = 80;  T = 256; P = 256 },
    @{ B = 160; T = 256; P = 128 },
    @{ B = 160; T = 256; P = 256 },
    @{ B = 160; T = 512; P = 128 },
    @{ B = 160; T = 512; P = 256 },
    @{ B = 240; T = 256; P = 128 },
    @{ B = 240; T = 256; P = 256 }
)

$results = @()
Write-Host "Benchmarking on GPU device $Device ..." -ForegroundColor Cyan

foreach ($c in $combos) {
    $tmpOut = Join-Path $repoRoot ("logs\tune-b{0}-t{1}-p{2}.log" -f $c.B, $c.T, $c.P)
    $tmpErr = Join-Path $repoRoot ("logs\tune-b{0}-t{1}-p{2}.err.log" -f $c.B, $c.T, $c.P)
    $tmpCkpt = Join-Path $repoRoot ("logs\tune-b{0}-t{1}-p{2}.ckpt" -f $c.B, $c.T, $c.P)

    $argList = @(
        "-i", $TargetFile,
        "--keyspace", $Keyspace,
        "-d", "$Device",
        "-b", "$($c.B)",
        "-t", "$($c.T)",
        "-p", "$($c.P)",
        "--compression", $Compression,
        "--continue", $tmpCkpt
    )

    Write-Host ("Testing b={0} t={1} p={2} ..." -f $c.B, $c.T, $c.P)
    $proc = Start-Process -FilePath $bin -ArgumentList $argList -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr -PassThru
    Start-Sleep -Seconds $SecondsPerTest

    if (-not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force
    }

    Start-Sleep -Milliseconds 300
    $text = ""
    if (Test-Path $tmpOut) {
        $text = Get-Content -Path $tmpOut -Raw
    }
    if (Test-Path $tmpErr) {
        $text += "`n" + (Get-Content -Path $tmpErr -Raw)
    }
    $speed = Get-MKeySpeed -Text $text
    $results += [PSCustomObject]@{
        Blocks  = $c.B
        Threads = $c.T
        Points  = $c.P
        MKeyPerSec = $speed
    }
}

$sorted = $results | Sort-Object MKeyPerSec -Descending
$best = $sorted | Select-Object -First 1

Write-Host ""
Write-Host "Top results:" -ForegroundColor Green
$sorted | Select-Object -First 5 | Format-Table -AutoSize

Write-Host ""
Write-Host ("Best settings for this machine: -b {0} -t {1} -p {2} (~{3} MKey/s)" -f $best.Blocks, $best.Threads, $best.Points, $best.MKeyPerSec) -ForegroundColor Cyan
Write-Host "Use those values with .\scripts\Run-BitCrack.ps1"
