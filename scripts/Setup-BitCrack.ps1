param(
    [switch]$BuildNow
)

$ErrorActionPreference = "Stop"

function Write-Step([string]$Message) {
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Resolve-MsBuildPath {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    if (-not (Test-Path $vswhere)) {
        throw "vswhere.exe not found. Install Visual Studio 2022 Build Tools."
    }

    $installPath = & $vswhere -latest -products * -requires Microsoft.Component.MSBuild -property installationPath
    if (-not $installPath) {
        throw "Visual Studio Build Tools with MSBuild not found."
    }

    $msbuildPath = Join-Path $installPath "MSBuild\Current\Bin\MSBuild.exe"
    if (-not (Test-Path $msbuildPath)) {
        throw "MSBuild.exe not found at $msbuildPath"
    }

    return $msbuildPath
}

function Resolve-CudaRoot {
    $cudaFromEnv = $env:CUDA_PATH
    if ($cudaFromEnv -and (Test-Path $cudaFromEnv)) {
        return $cudaFromEnv
    }

    $cudaBase = "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA"
    if (-not (Test-Path $cudaBase)) {
        return $null
    }

    $latest = Get-ChildItem -Path $cudaBase -Directory | Sort-Object Name -Descending | Select-Object -First 1
    if ($latest) {
        return $latest.FullName
    }

    return $null
}

function Update-BitCrackProps([string]$PropsPath, [string]$CudaRoot) {
    $cudaInclude = Join-Path $CudaRoot "include"
    $cudaLib = Join-Path $CudaRoot "lib\x64"

    if (-not (Test-Path $cudaInclude) -or -not (Test-Path $cudaLib)) {
        throw "CUDA include/lib folders not found under '$CudaRoot'."
    }

    [xml]$xml = Get-Content -Path $PropsPath
    $ns = New-Object System.Xml.XmlNamespaceManager($xml.NameTable)
    $ns.AddNamespace("msb", "http://schemas.microsoft.com/developer/msbuild/2003")

    $macroGroup = $xml.SelectSingleNode("//msb:PropertyGroup[@Label='UserMacros']", $ns)
    if (-not $macroGroup) {
        throw "Could not locate UserMacros group in BitCrack.props"
    }

    $cudaIncludeNode = $macroGroup.SelectSingleNode("msb:CUDA_INCLUDE", $ns)
    $cudaLibNode = $macroGroup.SelectSingleNode("msb:CUDA_LIB", $ns)
    $openclIncludeNode = $macroGroup.SelectSingleNode("msb:OPENCL_INCLUDE", $ns)
    $openclLibNode = $macroGroup.SelectSingleNode("msb:OPENCL_LIB", $ns)

    if (-not $cudaIncludeNode -or -not $cudaLibNode -or -not $openclIncludeNode -or -not $openclLibNode) {
        throw "Could not locate CUDA/OpenCL macro nodes in BitCrack.props"
    }

    $cudaIncludeNode.InnerText = $cudaInclude
    $cudaLibNode.InnerText = $cudaLib
    $openclIncludeNode.InnerText = $cudaInclude
    $openclLibNode.InnerText = $cudaLib

    $xml.Save($PropsPath)
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$propsPath = Join-Path $repoRoot "BitCrack.props"
$solutionPath = Join-Path $repoRoot "BitCrack.sln"

Write-Step "Detecting prerequisites"
$msbuild = Resolve-MsBuildPath
$cudaRoot = Resolve-CudaRoot

Write-Host "MSBuild: $msbuild" -ForegroundColor Green
if (-not $cudaRoot) {
    Write-Host ""
    Write-Host "CUDA Toolkit was not found." -ForegroundColor Yellow
    Write-Host "Install CUDA Toolkit first (recommended 12.x): https://developer.nvidia.com/cuda-downloads"
    Write-Host "Then re-run: .\scripts\Setup-BitCrack.ps1"
    exit 1
}

Write-Host "CUDA:    $cudaRoot" -ForegroundColor Green

Write-Step "Configuring BitCrack CUDA/OpenCL paths"
Update-BitCrackProps -PropsPath $propsPath -CudaRoot $cudaRoot
Write-Host "Updated BitCrack.props" -ForegroundColor Green

$shouldBuildNow = (-not $PSBoundParameters.ContainsKey("BuildNow")) -or $BuildNow
if (-not $shouldBuildNow) {
    Write-Host ""
    Write-Host "Setup complete. Build later with:"
    Write-Host "  `"$msbuild`" `"$solutionPath`" /m /p:Configuration=Release /p:Platform=x64 /t:cuKeyFinder"
    exit 0
}

Write-Step "Building cuKeyFinder (Release|x64)"
$cudaToolkitDir = $cudaRoot
if (-not $cudaToolkitDir.EndsWith("\")) {
    $cudaToolkitDir += "\\"
}

$buildArgs = @(
    $solutionPath,
    "/m",
    "/p:Configuration=Release",
    "/p:Platform=x64",
    "/p:PlatformToolset=v143",
    "/p:CudaToolkitDir=`"$cudaToolkitDir`"",
    "/t:cuKeyFinder"
)

$buildProc = Start-Process -FilePath $msbuild -ArgumentList $buildArgs -NoNewWindow -Wait -PassThru
if ($buildProc.ExitCode -ne 0) {
    throw "Build failed. Check output above."
}

$candidateBins = @(
    (Join-Path $repoRoot "x64\Release\cuBitCrack.exe"),
    (Join-Path $repoRoot "KeyFinder\x64\Release\cuBitCrack.exe"),
    (Join-Path $repoRoot "Release\cuBitCrack.exe")
)

$foundBin = $candidateBins | Where-Object { Test-Path $_ } | Select-Object -First 1
Write-Step "Build result"
if ($foundBin) {
    Write-Host "Built binary: $foundBin" -ForegroundColor Green
    Write-Host ""
    Write-Host "Next step:"
    Write-Host "  .\scripts\Run-BitCrack.ps1 -TargetFile .\targets.txt -Keyspace <start:end>"
} else {
    Write-Host "Build succeeded, but cuBitCrack.exe was not found in expected paths." -ForegroundColor Yellow
    Write-Host "Search manually in the repo for cuBitCrack.exe."
}
