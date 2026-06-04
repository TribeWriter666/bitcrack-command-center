# BitCrack Windows Quickstart (RTX 3080 Ti)

Use this only for authorized puzzle/competition targets.

## 1) Install prerequisites (one-time)

- Visual Studio 2022 Build Tools (already detected on your machine)
- CUDA Toolkit (install latest 12.x): [NVIDIA CUDA Downloads](https://developer.nvidia.com/cuda-downloads)
- NVIDIA driver (already present)

## 2) Build once

From project root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Setup-BitCrack.ps1
```

This script:
- Detects MSBuild
- Detects CUDA
- Updates `BitCrack.props` include/lib paths
- Builds `cuBitCrack.exe`

## 3) Prepare targets file

Create `targets.txt` with one address per line, for example:

```text
1FshYsUh3mqgsG29XpZ23eLjWV8Ur3VwH
```

## 4) (Recommended) Auto-tune for your GPU

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Tune-BitCrack.ps1 -TargetFile .\targets.txt
```

Use the best `-b -t -p` values it prints.

## 5) Run with checkpoint + log + dashboard

Example:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Run-BitCrack.ps1 `
  -TargetFile .\targets.txt `
  -Keyspace 1:+FFFFFFFFFF `
  -Blocks 160 -Threads 256 -Points 256 `
  -Dashboard
```

This creates:
- `.\checkpoints\run.ckpt` (resume progress)
- `.\results\found_keys.txt`
- `.\logs\bitcrack-*.log`

## Dashboard

There is no built-in GUI in BitCrack.  
`-Dashboard` opens a live PowerShell monitor (`Watch-BitCrack.ps1`) showing:
- GPU usage/temp/power
- Most recent solver output lines

## Safety checklist

- Run only on known puzzle/authorized addresses.
- Keep GPU temps below ~83C for long sessions.
- Keep power profile stable (avoid aggressive overclock during long runs).
- Always use checkpoints (`--continue`) so you can stop/resume safely.
- Verify any discovered result independently before acting.
