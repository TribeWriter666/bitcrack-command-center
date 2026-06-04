const el = (id) => document.getElementById(id);

const workloadPresets = {
  eco: { blocks: 64, threads: 256, points: 64, compression: "compressed" },
  balanced: { blocks: 96, threads: 256, points: 128, compression: "compressed" },
  high: { blocks: 160, threads: 256, points: 256, compression: "compressed" },
};
let lastRunConfigSignature = null;

function formatIntString(value) {
  if (!value && value !== 0) return "-";
  const str = String(value);
  if (!/^\d+$/.test(str)) return str;
  return str.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function toPercentCheckpointTag(percentInput) {
  const n = Number(percentInput);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(100, Math.max(0, n));
  const scaled = Math.floor(clamped * 100000000);
  const whole = Math.floor(scaled / 100000000);
  const frac = String(scaled % 100000000).padStart(8, "0");
  return `${whole}p${frac}`;
}

function inferWorkloadPreset(blocks, threads, points, compression) {
  for (const [name, preset] of Object.entries(workloadPresets)) {
    if (
      Number(blocks) === preset.blocks &&
      Number(threads) === preset.threads &&
      Number(points) === preset.points &&
      String(compression || "").toLowerCase() === preset.compression
    ) {
      return name;
    }
  }
  return "custom";
}

const fields = {
  targetAddress: el("targetAddress"),
  targetFile: el("targetFile"),
  keyspaceStart: el("keyspaceStart"),
  keyspaceEnd: el("keyspaceEnd"),
  usePercentStart: el("usePercentStart"),
  percentStart: el("percentStart"),
  computedStart: el("computedStart"),
  workloadPreset: el("workloadPreset"),
  blocks: el("blocks"),
  threads: el("threads"),
  points: el("points"),
  compression: el("compression"),
  checkpointFile: el("checkpointFile"),
  outFile: el("outFile"),
  stopExisting: el("stopExisting"),
  showDashboard: el("showDashboard"),
  profileName: el("profileName"),
  profileList: el("profileList"),
  actionStatus: el("actionStatus"),
  statusRunning: el("statusRunning"),
  statusSpeed: el("statusSpeed"),
  statusTotal: el("statusTotal"),
  statusAggregatePercent: el("statusAggregatePercent"),
  statusAggregateTotal: el("statusAggregateTotal"),
  statusProgress: el("statusProgress"),
  statusOverall: el("statusOverall"),
  statusSession: el("statusSession"),
  statusAdvanced: el("statusAdvanced"),
  statusTail: el("statusTail"),
  statusTargetFound: el("statusTargetFound"),
  statusGpuName: el("statusGpuName"),
  statusGpuLoad: el("statusGpuLoad"),
  statusGpuPower: el("statusGpuPower"),
  statusGpuTemp: el("statusGpuTemp"),
  statusGpuMem: el("statusGpuMem"),
  statusOutput: el("statusOutput"),
};

function getCurrentConfig() {
  return {
    targetAddress: fields.targetAddress.value.trim(),
    targetFile: fields.targetFile.value.trim(),
    keyspaceStart: fields.keyspaceStart.value.trim(),
    keyspaceEnd: fields.keyspaceEnd.value.trim(),
    usePercentStart: fields.usePercentStart.value === "true",
    percentStart: Number(fields.percentStart.value),
    blocks: Number(fields.blocks.value),
    threads: Number(fields.threads.value),
    points: Number(fields.points.value),
    compression: fields.compression.value,
    checkpointFile: fields.checkpointFile.value.trim(),
    outFile: fields.outFile.value.trim(),
    stopExisting: fields.stopExisting.value === "true",
    showDashboard: fields.showDashboard.value === "true",
  };
}

function applyConfig(config) {
  fields.targetAddress.value = config.targetAddress || "";
  fields.targetFile.value = config.targetFile || "";
  fields.keyspaceStart.value = config.keyspaceStart || "";
  fields.keyspaceEnd.value = config.keyspaceEnd || "";
  fields.usePercentStart.value = String(Boolean(config.usePercentStart));
  fields.percentStart.value = config.percentStart ?? 0;
  fields.blocks.value = config.blocks ?? 96;
  fields.threads.value = config.threads ?? 256;
  fields.points.value = config.points ?? 128;
  fields.compression.value = config.compression || "compressed";
  fields.checkpointFile.value = config.checkpointFile || ".\\checkpoints\\run-ui.ckpt";
  fields.outFile.value = config.outFile || ".\\results\\found_keys.txt";
  fields.stopExisting.value = String(config.stopExisting !== false);
  fields.showDashboard.value = String(config.showDashboard !== false);
  refreshCheckpointFileFromPercent();
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed: ${res.status}`);
  }
  return data;
}

async function refreshComputedStart() {
  try {
    const start = fields.keyspaceStart.value.trim();
    const end = fields.keyspaceEnd.value.trim();
    const pct = fields.percentStart.value;
    if (!start || !end || pct === "") {
      fields.computedStart.value = "";
      return;
    }
    const data = await api("/api/range/start-at-percent", {
      method: "POST",
      body: JSON.stringify({
        keyspaceStart: start,
        keyspaceEnd: end,
        percentStart: Number(pct),
      }),
    });
    fields.computedStart.value = data.startAtPercent;
  } catch (error) {
    fields.computedStart.value = `Error: ${error.message}`;
  }
}

function refreshCheckpointFileFromPercent() {
  if (fields.usePercentStart.value !== "true") {
    return;
  }
  const tag = toPercentCheckpointTag(fields.percentStart.value);
  if (!tag) {
    return;
  }
  fields.checkpointFile.value = `.\\checkpoints\\run-${tag}pct.ckpt`;
}

function getRunConfigSignature(runConfig) {
  return JSON.stringify({
    keyspaceStart: runConfig.keyspaceStart,
    keyspaceEnd: runConfig.keyspaceEnd,
    blocks: runConfig.blocks,
    threads: runConfig.threads,
    points: runConfig.points,
    compression: runConfig.compression,
    checkpointFile: runConfig.checkpointFile,
    targetFile: runConfig.targetFile,
    outFile: runConfig.outFile,
    percentStart: runConfig.percentStart,
  });
}

function syncFormFromRunConfig(runConfig) {
  if (!runConfig) return;
  fields.keyspaceStart.value = runConfig.keyspaceStart || fields.keyspaceStart.value;
  fields.keyspaceEnd.value = runConfig.keyspaceEnd || fields.keyspaceEnd.value;
  fields.blocks.value = Number.isFinite(runConfig.blocks) ? runConfig.blocks : fields.blocks.value;
  fields.threads.value = Number.isFinite(runConfig.threads) ? runConfig.threads : fields.threads.value;
  fields.points.value = Number.isFinite(runConfig.points) ? runConfig.points : fields.points.value;
  fields.compression.value = runConfig.compression || fields.compression.value;
  fields.checkpointFile.value = runConfig.checkpointFile || fields.checkpointFile.value;
  fields.targetFile.value = runConfig.targetFile || fields.targetFile.value;
  fields.outFile.value = runConfig.outFile || fields.outFile.value;
  fields.workloadPreset.value = inferWorkloadPreset(
    runConfig.blocks,
    runConfig.threads,
    runConfig.points,
    runConfig.compression
  );

  if (Number.isFinite(runConfig.percentStart)) {
    fields.usePercentStart.value = "true";
    fields.percentStart.value = Number(runConfig.percentStart.toFixed(8));
    fields.computedStart.value = runConfig.keyspaceStart || fields.computedStart.value;
  }
}

function onPresetChange() {
  const preset = fields.workloadPreset.value;
  if (!workloadPresets[preset]) return;
  fields.blocks.value = workloadPresets[preset].blocks;
  fields.threads.value = workloadPresets[preset].threads;
  fields.points.value = workloadPresets[preset].points;
  fields.compression.value = workloadPresets[preset].compression;
  fields.actionStatus.textContent =
    "Preset loaded in form. Click Start / Restart (or Apply Preset To Running Run) to apply it to the active process.";
}

async function refreshStatus() {
  try {
    const data = await api("/api/status");
    fields.statusRunning.textContent = data.running ? "Yes" : "No";
    fields.statusSpeed.textContent = data.latestSpeed ? `${data.latestSpeed.mkeys.toFixed(2)} MKey/s` : "-";
    fields.statusTotal.textContent = data.sessionChecked ? formatIntString(data.sessionChecked) : "-";
    fields.statusAggregatePercent.textContent =
      data.aggregate && data.aggregate.percentOfTotalRange != null
        ? `${data.aggregate.percentOfTotalRange.toFixed(8)}%`
        : "-";
    fields.statusAggregateTotal.textContent =
      data.aggregate && data.aggregate.totalChecked ? formatIntString(data.aggregate.totalChecked) : "-";
    fields.statusProgress.textContent = data.progress
      ? `${data.progress.inRangePercent.toFixed(8)}% (${data.progress.source})`
      : "-";
    fields.statusOverall.textContent =
      data.progress && data.progress.overallPercent != null ? `${data.progress.overallPercent.toFixed(8)}%` : "-";
    fields.statusSession.textContent = data.latestSpeed ? formatIntString(data.latestSpeed.total) : "-";
    fields.statusAdvanced.textContent =
      data.progress && data.progress.advancedKeys ? formatIntString(data.progress.advancedKeys) : "-";
    fields.statusTail.textContent = data.progress && data.progress.currentTail ? `...${data.progress.currentTail}` : "-";
    fields.statusTargetFound.textContent = data.targetFound ? "YES" : "No";
    fields.statusGpuName.textContent = data.gpu?.name || "-";
    fields.statusGpuLoad.textContent = data.gpu ? `${data.gpu.loadPercent}%` : "-";
    fields.statusGpuPower.textContent = data.gpu ? `${data.gpu.powerW.toFixed(2)} W` : "-";
    fields.statusGpuTemp.textContent = data.gpu ? `${data.gpu.tempC} C` : "-";
    fields.statusGpuMem.textContent = data.gpu
      ? `${formatIntString(data.gpu.memoryUsedMiB)} / ${formatIntString(data.gpu.memoryTotalMiB)} MiB`
      : "-";
    fields.statusOutput.textContent = data.latestLines?.length ? data.latestLines.join("\n") : "No log output yet.";
    if (data.running && data.runConfig) {
      const signature = getRunConfigSignature(data.runConfig);
      if (signature !== lastRunConfigSignature) {
        syncFormFromRunConfig(data.runConfig);
        lastRunConfigSignature = signature;
      }
    } else if (!data.running) {
      lastRunConfigSignature = null;
    }
  } catch (error) {
    fields.statusOutput.textContent = `Status error: ${error.message}`;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForRunningState(expectedRunning, timeoutMs = 30000, intervalMs = 750) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const status = await api("/api/status");
    if (Boolean(status.running) === Boolean(expectedRunning)) {
      return status;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for run state: ${expectedRunning ? "running" : "stopped"}.`);
}

async function startRun() {
  fields.actionStatus.textContent = "Starting run...";
  const payload = getCurrentConfig();
  const data = await api("/api/start", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  fields.actionStatus.textContent = `Run launched with ${data.launched.blocks} blocks, ${data.launched.threads} threads, ${data.launched.points} points (${data.launched.compression}).`;
  await refreshStatus();
  return data;
}

async function startRunFromButton() {
  try {
    await startRun();
  } catch (error) {
    fields.actionStatus.textContent = `Start failed: ${error.message}`;
  }
}

async function applyPresetToRunningRun() {
  try {
    if (!workloadPresets[fields.workloadPreset.value]) {
      fields.actionStatus.textContent =
        "Choose Eco, Balanced, or High first. Custom has no preset values to auto-apply.";
      return;
    }

    onPresetChange();
    fields.stopExisting.value = "true";
    fields.actionStatus.textContent = "Applying preset: stopping current run...";

    const status = await api("/api/status");
    if (status.running) {
      await api("/api/stop", { method: "POST" });
      await waitForRunningState(false, 30000, 750);
    }

    fields.actionStatus.textContent = "Applying preset: launching new run...";
    await startRun();
    await waitForRunningState(true, 30000, 750);
    fields.actionStatus.textContent = "Preset applied and run restarted successfully.";
  } catch (error) {
    fields.actionStatus.textContent = `Apply preset failed: ${error.message}`;
  }
}

async function stopRun() {
  try {
    fields.actionStatus.textContent = "Stopping run...";
    await api("/api/stop", { method: "POST" });
    await waitForRunningState(false, 30000, 750);
    fields.actionStatus.textContent = "Run stopped.";
    await refreshStatus();
  } catch (error) {
    fields.actionStatus.textContent = `Stop failed: ${error.message}`;
  }
}

async function loadProfiles() {
  const data = await api("/api/profiles");
  fields.profileList.innerHTML = "";
  for (const p of data.profiles) {
    const opt = document.createElement("option");
    opt.value = p.name;
    opt.textContent = p.name;
    opt.dataset.config = JSON.stringify(p.config || {});
    fields.profileList.appendChild(opt);
  }
}

async function saveProfile() {
  const name = fields.profileName.value.trim();
  if (!name) {
    fields.actionStatus.textContent = "Enter a profile name first.";
    return;
  }
  const data = await api("/api/profiles");
  const profiles = data.profiles.filter((p) => p.name !== name);
  profiles.push({ name, config: getCurrentConfig() });
  await api("/api/profiles", {
    method: "POST",
    body: JSON.stringify({ profiles }),
  });
  await loadProfiles();
  fields.actionStatus.textContent = `Saved profile "${name}".`;
}

function loadSelectedProfile() {
  const selected = fields.profileList.selectedOptions[0];
  if (!selected) {
    fields.actionStatus.textContent = "Select a profile first.";
    return;
  }
  const config = JSON.parse(selected.dataset.config || "{}");
  applyConfig(config);
  refreshComputedStart();
  fields.actionStatus.textContent = `Loaded profile "${selected.value}".`;
}

async function init() {
  const settingsToggle = el("settingsToggle");
  const settingsPanel = el("settingsPanel");
  const defaults = await api("/api/config/defaults");
  applyConfig(defaults);
  await refreshComputedStart();
  await loadProfiles();
  await refreshStatus();

  fields.workloadPreset.addEventListener("change", onPresetChange);
  fields.keyspaceStart.addEventListener("input", refreshComputedStart);
  fields.keyspaceEnd.addEventListener("input", refreshComputedStart);
  fields.percentStart.addEventListener("input", () => {
    refreshComputedStart();
    refreshCheckpointFileFromPercent();
  });
  fields.usePercentStart.addEventListener("change", () => {
    refreshComputedStart();
    refreshCheckpointFileFromPercent();
  });
  fields.blocks.addEventListener("input", () => (fields.workloadPreset.value = "custom"));
  fields.threads.addEventListener("input", () => (fields.workloadPreset.value = "custom"));
  fields.points.addEventListener("input", () => (fields.workloadPreset.value = "custom"));

  el("btnStart").addEventListener("click", startRunFromButton);
  el("btnStop").addEventListener("click", stopRun);
  el("btnApplyPreset").addEventListener("click", applyPresetToRunningRun);
  el("btnSaveProfile").addEventListener("click", saveProfile);
  el("btnLoadProfile").addEventListener("click", loadSelectedProfile);

  if (settingsToggle && settingsPanel) {
    settingsToggle.addEventListener("click", (event) => {
      event.stopPropagation();
      settingsPanel.classList.toggle("hidden");
    });
    settingsPanel.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    document.addEventListener("click", () => {
      settingsPanel.classList.add("hidden");
    });
  }

  setInterval(refreshStatus, 3000);
}

init().catch((error) => {
  fields.actionStatus.textContent = `Init failed: ${error.message}`;
});
