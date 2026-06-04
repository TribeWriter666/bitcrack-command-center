const express = require("express");
const fs = require("fs/promises");
const path = require("path");
const { execFile } = require("child_process");

const app = express();
const PORT = process.env.PORT || 4141;

const REPO_ROOT = path.resolve(__dirname, "..");
const RUN_SCRIPT = path.join(REPO_ROOT, "scripts", "Run-BitCrack.ps1");
const STATE_LOG_FILE = path.join(REPO_ROOT, ".state", "active-log.txt");
const LOGS_DIR = path.join(REPO_ROOT, "logs");
const TARGETS_FILE = path.join(REPO_ROOT, "targets.txt");
const PROFILES_FILE = path.join(__dirname, "data", "profiles.json");
const CHECKPOINTS_DIR = path.join(REPO_ROOT, "checkpoints");
const DEFAULT_RANGE_START = "0000000000000000000000000000000000000000000000400000000000000000";
const DEFAULT_RANGE_END = "00000000000000000000000000000000000000000000007fffffffffffffffff";

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function stripControlChars(text) {
  return String(text || "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

async function readTextSmart(filePath) {
  const buffer = await fs.readFile(filePath);
  if (!buffer || buffer.length === 0) {
    return "";
  }

  // PowerShell/Tee-Object can emit UTF-16LE/BE; detect null-byte pattern on both byte parities.
  let zeroOdd = 0;
  let zeroEven = 0;
  const sampleLength = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLength; i++) {
    if (buffer[i] === 0) {
      if (i % 2 === 0) zeroEven++;
      else zeroOdd++;
    }
  }

  const likelyUtf16Le = zeroOdd > sampleLength / 8;
  const likelyUtf16Be = zeroEven > sampleLength / 8 && zeroEven > zeroOdd;
  let text;
  if (likelyUtf16Le) {
    text = buffer.toString("utf16le");
  } else if (likelyUtf16Be) {
    const swapped = Buffer.allocUnsafe(buffer.length);
    for (let i = 0; i < buffer.length - 1; i += 2) {
      swapped[i] = buffer[i + 1];
      swapped[i + 1] = buffer[i];
    }
    if (buffer.length % 2 === 1) {
      swapped[buffer.length - 1] = buffer[buffer.length - 1];
    }
    text = swapped.toString("utf16le");
  } else {
    text = buffer.toString("utf8");
  }
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  return stripControlChars(text);
}

function runPowerShell(command) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
      { cwd: REPO_ROOT, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || stdout || error.message));
          return;
        }
        resolve((stdout || "").trim());
      }
    );
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getBitCrackPids() {
  const pidsRaw = await runPowerShell(
    "(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cuBitCrack.exe' } | Select-Object -ExpandProperty ProcessId) -join ','"
  );
  return pidsRaw
    ? pidsRaw
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
}

async function getBitCrackProcesses() {
  const raw = await runPowerShell(
    "(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cuBitCrack.exe' } | Select-Object ProcessId, CommandLine) | ConvertTo-Json -Compress"
  );
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .map((row) => ({
      processId: String(row.ProcessId || "").trim(),
      commandLine: String(row.CommandLine || "").trim(),
    }))
    .filter((row) => row.processId);
}

function normalizeHex64(value) {
  const cleaned = String(value || "").trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(cleaned)) {
    throw new Error("Hex value must contain only 0-9 and a-f.");
  }
  if (cleaned.length > 64) {
    throw new Error("Hex value must be 64 chars or less.");
  }
  return cleaned.padStart(64, "0");
}

function psSingleQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

const PERCENT_SCALE_DIGITS = 8n;
const PERCENT_SCALE = 10n ** PERCENT_SCALE_DIGITS;

function parsePercentToScaled(percentInput) {
  const raw = String(percentInput ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new Error("Percent must be a number.");
  }
  const [intPartRaw, fracPartRaw = ""] = raw.split(".");
  const intPart = BigInt(intPartRaw);
  if (intPart > 100n) {
    throw new Error("Percent must be between 0 and 100.");
  }
  const fracPart = fracPartRaw.slice(0, Number(PERCENT_SCALE_DIGITS)).padEnd(Number(PERCENT_SCALE_DIGITS), "0");
  const scaled = intPart * PERCENT_SCALE + BigInt(fracPart || "0");
  if (scaled > 100n * PERCENT_SCALE) {
    throw new Error("Percent must be between 0 and 100.");
  }
  return scaled;
}

function calculateStartAtPercent(startHex, endHex, percentInput) {
  const start = BigInt(`0x${normalizeHex64(startHex)}`);
  const end = BigInt(`0x${normalizeHex64(endHex)}`);
  if (end < start) {
    throw new Error("Keyspace end must be greater than or equal to keyspace start.");
  }

  const scaledPercent = parsePercentToScaled(percentInput);
  const range = end - start + 1n;
  const offset = (range * scaledPercent) / (100n * PERCENT_SCALE);
  const newStart = start + offset;
  const clamped = newStart > end ? end : newStart;
  return clamped.toString(16).padStart(64, "0");
}

function formatPercentTag(percentInput) {
  const scaled = parsePercentToScaled(percentInput);
  const whole = scaled / PERCENT_SCALE;
  const frac = (scaled % PERCENT_SCALE).toString().padStart(Number(PERCENT_SCALE_DIGITS), "0");
  return `${whole.toString()}p${frac}`;
}

function parseStartPercentFromCheckpointPath(checkpointPath) {
  if (!checkpointPath) return null;
  const name = path.basename(checkpointPath, path.extname(checkpointPath));
  const modern = name.match(/run-(\d+)p(\d{1,8})pct/i);
  const legacy = name.match(/run-(\d+)pct/i);
  if (modern) {
    const value = Number(`${modern[1]}.${modern[2].padEnd(Number(PERCENT_SCALE_DIGITS), "0")}`);
    return Number.isFinite(value) ? value : null;
  }
  if (legacy) {
    const digits = legacy[1];
    if (digits.length <= 2) {
      const value = Number(digits);
      return Number.isFinite(value) ? value : null;
    }
    if (digits.length === 3) {
      const value = Number(`${digits.slice(0, 2)}.${digits.slice(2)}`);
      return Number.isFinite(value) ? value : null;
    }
    const value = Number(digits) / 10000;
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

async function ensureProfilesFile() {
  try {
    await fs.access(PROFILES_FILE);
  } catch {
    await fs.mkdir(path.dirname(PROFILES_FILE), { recursive: true });
    await fs.writeFile(PROFILES_FILE, "[]\n", "utf8");
  }
}

async function computeAggregateCheckpointStats(baseStartHex, baseEndHex) {
  let files;
  try {
    files = await fs.readdir(CHECKPOINTS_DIR);
  } catch {
    return { totalChecked: "0", percentOfTotalRange: 0, filesCount: 0 };
  }

  const checkpointFiles = files.filter((name) => /\.ckpt$/i.test(name));
  if (!checkpointFiles.length) {
    return { totalChecked: "0", percentOfTotalRange: 0, filesCount: 0 };
  }

  let totalChecked = 0n;
  let filesCount = 0;

  for (const name of checkpointFiles) {
    try {
      const abs = path.join(CHECKPOINTS_DIR, name);
      const content = await readTextSmart(abs);
      const parsed = parseCheckpointContent(content);
      if (!parsed) continue;
      const start = BigInt(`0x${parsed.start}`);
      const next = BigInt(`0x${parsed.next}`);
      const end = BigInt(`0x${parsed.end}`);
      const clampedNext = next > end ? end : next;
      const advanced = clampedNext > start ? clampedNext - start : 0n;
      totalChecked += advanced;
      filesCount++;
    } catch {
      // ignore unreadable checkpoint file
    }
  }

  const baseStart = BigInt(`0x${normalizeHex64(baseStartHex)}`);
  const baseEnd = BigInt(`0x${normalizeHex64(baseEndHex)}`);
  const totalRange = baseEnd - baseStart + 1n;
  const percentOfTotalRange =
    totalRange > 0n ? Number((totalChecked * 10000000000n) / totalRange) / 100000000 : 0;

  return {
    totalChecked: totalChecked.toString(),
    percentOfTotalRange,
    filesCount,
  };
}

async function getActiveLogPath() {
  try {
    const raw = (await readTextSmart(STATE_LOG_FILE)).trim();
    if (!raw) {
      throw new Error("empty");
    }
    const abs = path.isAbsolute(raw) ? raw : path.join(REPO_ROOT, raw);
    await fs.access(abs);
    return abs;
  } catch {
    try {
      const files = await fs.readdir(LOGS_DIR);
      const bitcrackLogs = files.filter((f) => /^bitcrack-.*\.log$/i.test(f));
      if (!bitcrackLogs.length) {
        return null;
      }

      let latest = null;
      for (const file of bitcrackLogs) {
        const abs = path.join(LOGS_DIR, file);
        const stat = await fs.stat(abs);
        if (!latest || stat.mtimeMs > latest.mtimeMs) {
          latest = { abs, mtimeMs: stat.mtimeMs };
        }
      }
      return latest ? latest.abs : null;
    } catch {
      return null;
    }
  }
}

function parseCheckpointContent(content) {
  const map = {};
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*([^=]+)=(.+)\s*$/);
    if (m) {
      map[m[1].trim().toLowerCase()] = m[2].trim();
    }
  }
  if (!map.start || !map.next || !map.end) {
    return null;
  }
  return map;
}

function parseLatestSolverLine(logContent) {
  const lines = logContent.split(/\r?\n/);
  let latest = null;
  const re = /NVIDIA.*\|\s+\d+\s+target\s+([0-9.]+)\s+MKey\/s\s+\(([0-9,]+)\s+total\)\s+\[([0-9:]+)\]/;
  for (const line of lines) {
    const m = line.match(re);
    if (m) {
      latest = {
        line,
        mkeys: Number(m[1]),
        total: BigInt(m[2].replace(/,/g, "")),
        elapsed: m[3],
      };
    }
  }
  return latest;
}

function parseSolverStats(logContent) {
  const lines = logContent.split(/\r?\n/);
  const re = /NVIDIA.*\|\s+\d+\s+target\s+([0-9.]+)\s+MKey\/s\s+\(([0-9,]+)\s+total\)\s+\[([0-9:]+)\]/;
  let first = null;
  let latest = null;
  for (const line of lines) {
    const m = line.match(re);
    if (!m) continue;
    const sample = {
      line,
      mkeys: Number(m[1]),
      total: BigInt(m[2].replace(/,/g, "")),
      elapsed: m[3],
    };
    if (!first) first = sample;
    latest = sample;
  }
  if (!latest) return null;
  return {
    first,
    latest,
    sessionChecked: first ? (latest.total - first.total).toString() : "0",
  };
}

function parseStartFromLog(logContent) {
  const m = logContent.match(/Starting at:\s*([0-9A-Fa-f]+)/);
  return m ? m[1].toLowerCase().padStart(64, "0") : null;
}

function parseCheckpointPathFromLog(logContent) {
  const matches = [...logContent.matchAll(/Loading '([^']+\.ckpt)'/g)];
  if (!matches.length) {
    return null;
  }
  const raw = matches[matches.length - 1][1].trim();
  return path.isAbsolute(raw) ? raw : path.join(REPO_ROOT, raw);
}

function computeProgress(checkpointMap, logStartHex, totalFromLog) {
  const start = BigInt(`0x${checkpointMap.start}`);
  const next = BigInt(`0x${checkpointMap.next}`);
  const end = BigInt(`0x${checkpointMap.end}`);
  const range = end - start + 1n;
  if (range <= 0n) {
    return null;
  }

  let current = next;
  let source = "checkpoint";
  if (logStartHex && totalFromLog !== null && totalFromLog !== undefined) {
    const logStart = BigInt(`0x${logStartHex}`);
    current = logStart + totalFromLog;
    source = "live";
  }

  if (current < start) current = start;
  if (current > end) current = end;

  const advanced = current - start;
  const inRangePercent = Number((advanced * 10000000000n) / range) / 100000000;
  return {
    inRangePercent,
    currentHex: current.toString(16).padStart(64, "0"),
    currentTail: current.toString(16).padStart(64, "0").slice(-16),
    startHex: checkpointMap.start,
    endHex: checkpointMap.end,
    totalChecked: totalFromLog ? totalFromLog.toString() : null,
    advancedKeys: advanced.toString(),
    source,
  };
}

function parseOverallPercentFromCheckpointPath(checkpointPath, inRangePercent) {
  if (!checkpointPath || inRangePercent == null) return null;
  const startPercent = parseStartPercentFromCheckpointPath(checkpointPath);
  if (!Number.isFinite(startPercent)) return null;
  return startPercent + (100 - startPercent) * (inRangePercent / 100);
}

function parseRunConfigFromLog(logContent, checkpointPath) {
  const keyspaceMatch = logContent.match(/Keyspace:\s*([0-9A-Fa-f]+):([0-9A-Fa-f]+)/);
  if (!keyspaceMatch) return null;
  const blocksMatch = logContent.match(/Blocks:\s*(\d+)/);
  const threadsMatch = logContent.match(/Threads:\s*(\d+)/);
  const pointsMatch = logContent.match(/Points:\s*(\d+)/);
  const compressionMatch = logContent.match(/Compression:\s*(compressed|uncompressed|both)/i);
  const targetFileMatch = logContent.match(/Target file:\s*(.+)/);
  const outFileMatch = logContent.match(/Result file:\s*(.+)/);

  return {
    keyspaceStart: keyspaceMatch[1].toLowerCase().padStart(64, "0"),
    keyspaceEnd: keyspaceMatch[2].toLowerCase().padStart(64, "0"),
    blocks: blocksMatch ? Number(blocksMatch[1]) : null,
    threads: threadsMatch ? Number(threadsMatch[1]) : null,
    points: pointsMatch ? Number(pointsMatch[1]) : null,
    compression: compressionMatch ? compressionMatch[1].toLowerCase() : null,
    targetFile: targetFileMatch ? targetFileMatch[1].trim() : null,
    outFile: outFileMatch ? outFileMatch[1].trim() : null,
    checkpointFile: checkpointPath || null,
    percentStart: parseStartPercentFromCheckpointPath(checkpointPath),
  };
}

function parseRunConfigFromCommandLine(commandLine) {
  if (!commandLine) return null;
  const keyspaceMatch = commandLine.match(/--keyspace\s+([0-9A-Fa-f]+):([0-9A-Fa-f]+)/);
  if (!keyspaceMatch) return null;
  const blocksMatch = commandLine.match(/-b\s+(\d+)/);
  const threadsMatch = commandLine.match(/-t\s+(\d+)/);
  const pointsMatch = commandLine.match(/-p\s+(\d+)/);
  const compressionMatch = commandLine.match(/--compression\s+(compressed|uncompressed|both)/i);
  const checkpointMatch = commandLine.match(/--continue\s+([^\s]+)/);
  const targetFileMatch = commandLine.match(/-i\s+([^\s]+)/);
  const outFileMatch = commandLine.match(/-o\s+([^\s]+)/);
  const checkpointFile = checkpointMatch ? checkpointMatch[1] : null;
  return {
    keyspaceStart: keyspaceMatch[1].toLowerCase().padStart(64, "0"),
    keyspaceEnd: keyspaceMatch[2].toLowerCase().padStart(64, "0"),
    blocks: blocksMatch ? Number(blocksMatch[1]) : null,
    threads: threadsMatch ? Number(threadsMatch[1]) : null,
    points: pointsMatch ? Number(pointsMatch[1]) : null,
    compression: compressionMatch ? compressionMatch[1].toLowerCase() : null,
    targetFile: targetFileMatch ? targetFileMatch[1] : null,
    outFile: outFileMatch ? outFileMatch[1] : null,
    checkpointFile,
    percentStart: parseStartPercentFromCheckpointPath(checkpointFile),
  };
}

function parseTargetFound(logContent) {
  return /(private key|found key|address found|result)/i.test(logContent);
}

async function readGpuStats() {
  try {
    const out = await runPowerShell(
      "nvidia-smi --query-gpu=name,utilization.gpu,temperature.gpu,power.draw,memory.used,memory.total --format=csv,noheader,nounits"
    );
    if (!out) return null;
    const firstLine = out.split(/\r?\n/).find((line) => line.trim().length > 0);
    if (!firstLine) return null;
    const parts = firstLine.split(",").map((x) => x.trim());
    if (parts.length < 6) return null;
    return {
      name: parts[0],
      loadPercent: Number(parts[1]),
      tempC: Number(parts[2]),
      powerW: Number(parts[3]),
      memoryUsedMiB: Number(parts[4]),
      memoryTotalMiB: Number(parts[5]),
    };
  } catch {
    return null;
  }
}

app.get("/api/config/defaults", async (_req, res) => {
  res.json({
    targetFile: ".\\targets.txt",
    keyspaceStart: DEFAULT_RANGE_START,
    keyspaceEnd: DEFAULT_RANGE_END,
    percentStart: 35,
    workloadPreset: "balanced",
    blocks: 96,
    threads: 256,
    points: 128,
    compression: "compressed",
    checkpointFile: ".\\checkpoints\\run-35p00000000pct.ckpt",
    outFile: ".\\results\\found_keys.txt",
    stopExisting: true,
    showDashboard: true,
  });
});

app.post("/api/range/start-at-percent", async (req, res) => {
  try {
    const { keyspaceStart, keyspaceEnd, percentStart } = req.body;
    const startAtPercent = calculateStartAtPercent(keyspaceStart, keyspaceEnd, percentStart);
    res.json({ startAtPercent });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/start", async (req, res) => {
  try {
    const {
      targetAddress,
      targetFile = ".\\targets.txt",
      keyspaceStart,
      keyspaceEnd,
      usePercentStart,
      percentStart,
      blocks,
      threads,
      points,
      compression = "compressed",
      checkpointFile = ".\\checkpoints\\run-ui.ckpt",
      outFile = ".\\results\\found_keys.txt",
      stopExisting = true,
      showDashboard = true,
    } = req.body;

    const normalizedStart = normalizeHex64(keyspaceStart);
    const normalizedEnd = normalizeHex64(keyspaceEnd);
    const parsedBlocks = Number(blocks);
    const parsedThreads = Number(threads);
    const parsedPoints = Number(points);
    if (!Number.isInteger(parsedBlocks) || parsedBlocks < 1) {
      throw new Error("Blocks must be a positive integer.");
    }
    if (!Number.isInteger(parsedThreads) || parsedThreads < 32 || parsedThreads % 32 !== 0) {
      throw new Error("Threads must be a positive multiple of 32.");
    }
    if (!Number.isInteger(parsedPoints) || parsedPoints < 1) {
      throw new Error("Points must be a positive integer.");
    }

    const effectiveStart = usePercentStart
      ? calculateStartAtPercent(normalizedStart, normalizedEnd, percentStart)
      : normalizedStart;
    const effectiveCheckpointFile =
      usePercentStart === true
        ? `.\\checkpoints\\run-${formatPercentTag(percentStart)}pct.ckpt`
        : checkpointFile;

    if (targetAddress && String(targetAddress).trim()) {
      await fs.writeFile(TARGETS_FILE, `${String(targetAddress).trim()}\n`, "utf8");
    }

    const keyspace = `${effectiveStart}:${normalizedEnd}`;
    const psArgItems = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      RUN_SCRIPT,
      "-TargetFile",
      targetFile,
      "-Keyspace",
      keyspace,
      "-Device",
      "0",
      "-Blocks",
      String(parsedBlocks),
      "-Threads",
      String(parsedThreads),
      "-Points",
      String(parsedPoints),
      "-Compression",
      compression,
      "-CheckpointFile",
      effectiveCheckpointFile,
      "-OutFile",
      outFile,
    ];
    if (stopExisting) psArgItems.push("-StopExisting");
    if (showDashboard) psArgItems.push("-Dashboard");

    const psArrayLiteral = `@(${psArgItems.map(psSingleQuote).join(", ")})`;
    await runPowerShell(
      `Start-Process -FilePath 'powershell' -WindowStyle Hidden -WorkingDirectory ${psSingleQuote(
        REPO_ROOT
      )} -ArgumentList ${psArrayLiteral}`
    );

    let running = false;
    for (let i = 0; i < 20; i++) {
      const pids = await getBitCrackPids();
      if (pids.length > 0) {
        running = true;
        break;
      }
      await sleep(500);
    }
    if (!running) {
      throw new Error("Launch command sent, but no active cuBitCrack process was detected.");
    }

    res.json({
      ok: true,
      launched: {
        keyspace,
        blocks: parsedBlocks,
        threads: parsedThreads,
        points: parsedPoints,
        compression,
        checkpointFile: effectiveCheckpointFile,
      },
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/stop", async (_req, res) => {
  try {
    await runPowerShell(
      "$procs = Get-Process -Name cuBitCrack -ErrorAction SilentlyContinue; " +
        "if ($procs) { " +
        "$procs | Stop-Process -ErrorAction SilentlyContinue; " +
        "Start-Sleep -Seconds 2; " +
        "$still = Get-Process -Name cuBitCrack -ErrorAction SilentlyContinue; " +
        "if ($still) { $still | Stop-Process -Force -ErrorAction SilentlyContinue } " +
        "} ; exit 0"
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/status", async (_req, res) => {
  try {
    const processes = await getBitCrackProcesses();
    const pids = processes.map((p) => p.processId);

    const gpu = await readGpuStats();
    const activeLog = await getActiveLogPath();
    let latestLines = [];
    let latestSpeed = null;
    let progress = null;
    let checkpointPath = null;
    let sessionChecked = null;
    let targetFound = false;
    let runConfig = processes.length ? parseRunConfigFromCommandLine(processes[0].commandLine) : null;
    const aggregate = await computeAggregateCheckpointStats(DEFAULT_RANGE_START, DEFAULT_RANGE_END);

    if (activeLog) {
      const logText = await readTextSmart(activeLog);
      latestLines = logText
        .split(/\r?\n/)
        .map((line) => stripControlChars(line))
        .filter(Boolean)
        .slice(-12);
      const stats = parseSolverStats(logText);
      const latest = parseLatestSolverLine(logText);
      targetFound = parseTargetFound(logText);
      if (latest) {
        latestSpeed = {
          mkeys: latest.mkeys,
          total: latest.total.toString(),
          elapsed: latest.elapsed,
        };
      }
      if (stats) {
        sessionChecked = stats.sessionChecked;
      }

      checkpointPath = parseCheckpointPathFromLog(logText);
      try {
        if (!checkpointPath) {
          const stateCheckpointPath = path.join(REPO_ROOT, ".state", "active-checkpoint.txt");
          const rawCheckpoint = (await readTextSmart(stateCheckpointPath)).trim();
          if (rawCheckpoint) {
            checkpointPath = path.isAbsolute(rawCheckpoint)
              ? rawCheckpoint
              : path.join(REPO_ROOT, rawCheckpoint);
          }
        }
      } catch {
        // active checkpoint state may not exist yet
      }

      if (!runConfig) {
        runConfig = parseRunConfigFromLog(logText, checkpointPath);
      }

      if (checkpointPath) {
        try {
          const ckpt = await readTextSmart(checkpointPath);
          const parsed = parseCheckpointContent(ckpt);
          if (parsed) {
            progress = computeProgress(parsed, parseStartFromLog(logText), latest ? latest.total : null);
            if (progress) {
              progress.overallPercent = parseOverallPercentFromCheckpointPath(checkpointPath, progress.inRangePercent);
            }
          }
        } catch {
          // checkpoint may not exist yet
        }
      }
    }

    res.json({
      running: pids.length > 0,
      pids,
      activeLog,
      checkpointPath,
      latestLines,
      latestSpeed,
      sessionChecked,
      targetFound,
      gpu,
      progress,
      runConfig,
      aggregate,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/profiles", async (_req, res) => {
  try {
    await ensureProfilesFile();
    const raw = await fs.readFile(PROFILES_FILE, "utf8");
    const profiles = JSON.parse(raw);
    res.json({ profiles: Array.isArray(profiles) ? profiles : [] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/profiles", async (req, res) => {
  try {
    const { profiles } = req.body;
    if (!Array.isArray(profiles)) {
      throw new Error("profiles must be an array.");
    }
    await ensureProfilesFile();
    await fs.writeFile(PROFILES_FILE, `${JSON.stringify(profiles, null, 2)}\n`, "utf8");
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`BitCrack Dashboard listening on http://localhost:${PORT}`);
});
