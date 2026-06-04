# Creates github.com repo "bitcrack-command-center" and pushes main (requires: gh auth login)
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$status = gh auth status 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "GitHub CLI is not logged in. Run:" -ForegroundColor Yellow
    Write-Host "  gh auth login -h github.com -p https -w" -ForegroundColor Cyan
    exit 1
}

$existing = gh repo view bitcrack-command-center 2>$null
if ($LASTEXITCODE -eq 0) {
    Write-Host "Remote repo already exists. Pushing..." -ForegroundColor Cyan
    if (-not (git remote get-url origin 2>$null)) {
        $url = (gh repo view bitcrack-command-center --json url -q ".url") + ".git"
        git remote add origin $url
    }
    git push -u origin main
    exit $LASTEXITCODE
}

gh repo create bitcrack-command-center `
    --public `
    --source=. `
    --remote=origin `
    --description "BitCrack with Windows PowerShell tooling and local web Command Center dashboard" `
    --push

Write-Host ""
Write-Host "Done. Open:" -ForegroundColor Green
gh repo view bitcrack-command-center --web
