import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";

export const DOCTOR_EXIT_CODES = Object.freeze({
  OK: 0,
  ENV_ERROR: 1,
  USAGE_ERROR: 2,
  PERMISSION_ERROR: 3,
  UI_OR_WORKSPACE_ERROR: 4,
  STRICT_WARN: 5,
});

const TESTED_GEMINI_MAJOR_MINOR = "1.159";
const EXPECTED_MCP_TOOLS = ["gemini_status", "gemini_dispatch", "gemini_wait", "gemini_revise"];
const GEMINI_BUNDLE_ID = "com.google.GeminiMacOS";

export function sanitizeHomePath(p, homeDir = os.homedir()) {
  if (!p || typeof p !== "string") return "";
  if (homeDir && p === homeDir) return "~";
  if (homeDir && p.startsWith(`${homeDir}/`)) {
    return `~/${p.slice(homeDir.length + 1)}`;
  }
  return p;
}

export function parseMacOSVersion(raw) {
  const clean = String(raw || "").trim();
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) {
    return { raw: clean, major: 0, minor: 0, patch: 0, isMacOS273Plus: false };
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2] || "0", 10);
  const patch = Number.parseInt(match[3] || "0", 10);
  const isMacOS273Plus = major > 27 || (major === 27 && minor >= 3);
  return { raw: clean, major, minor, patch, isMacOS273Plus };
}

export function parseNodeMajor(verStr) {
  const match = String(verStr || "").trim().replace(/^v/, "").match(/^(\d+)/);
  return match ? Number.parseInt(match[1], 10) : 0;
}

export function extractAppBundlePath(execPath) {
  const s = String(execPath || "").trim();
  const idx = s.indexOf(".app/");
  if (idx !== -1) return s.slice(0, idx + 4);
  if (s.endsWith(".app")) return s;
  return "";
}

function defaultRunSync(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 8000,
    env: opts.env || process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function detectHostApp(deps = {}) {
  const runSync = deps.runSync || defaultRunSync;
  const env = deps.env || process.env;
  const homeDir = deps.homeDir || os.homedir();
  const startPid = deps.pid ?? process.pid;

  const chain = [];
  let curPid = startPid;
  const visited = new Set();
  for (let i = 0; i < 14 && curPid > 1 && !visited.has(curPid); i++) {
    visited.add(curPid);
    const res = runSync("ps", ["-o", "ppid=,comm=", "-p", String(curPid)], { timeoutMs: 3000 });
    if (res.status !== 0 || !res.stdout) break;
    const line = String(res.stdout).trim();
    const m = line.match(/^(\d+)\s+(.+)$/);
    if (!m) break;
    const ppid = Number.parseInt(m[1], 10);
    const comm = m[2].trim();
    chain.push({ pid: curPid, ppid, comm });
    curPid = ppid;
  }

  let appBundle = "";
  let execPath = "";
  for (const item of chain) {
    const bundle = extractAppBundlePath(item.comm);
    if (bundle) {
      appBundle = bundle;
      execPath = item.comm;
      break;
    }
  }

  const envBundleId = env.__CFBundleIdentifier || "";
  const termProgram = env.TERM_PROGRAM || "";
  let name = "";
  let source = "process_tree";

  if (appBundle) {
    name = path.basename(appBundle, ".app");
  } else if (termProgram) {
    name = termProgram;
    source = "env:TERM_PROGRAM";
  } else if (envBundleId) {
    name = envBundleId;
    source = "env:__CFBundleIdentifier";
  } else if (chain.length > 1) {
    execPath = chain.slice(1).find((item) => /^node(?:js)?$/.test(path.basename(item.comm)))?.comm || chain[0]?.comm || chain[1].comm;
    name = path.basename(execPath);
    source = "parent_process";
  } else {
    name = "Unknown Host";
    source = "unknown";
  }

  const displayPath = sanitizeHomePath(appBundle || execPath || name, homeDir);
  const ambiguous = !appBundle && !envBundleId;

  return {
    name,
    bundlePath: sanitizeHomePath(appBundle, homeDir),
    executablePath: sanitizeHomePath(execPath, homeDir),
    displayPath,
    bundleId: envBundleId || null,
    source,
    ambiguous,
  };
}

export function detectUiLocaleHint(inputDesc = "", modelButtonDesc = "") {
  const combined = `${inputDesc || ""} ${modelButtonDesc || ""}`.trim();
  if (!combined) return "unknown";
  if (/[\u4e00-\u9fff]/.test(combined)) return "zh";
  if (/[A-Za-z]/.test(combined)) return "en";
  return "other";
}

export function detectTitleSeparatorSupport(windowTitle = "") {
  const s = String(windowTitle || "");
  if (!s) return { hasTitle: false, recognizedPrefix: false };
  const recognizedPrefix = /^Gemini [-–—] /.test(s) || s.trim() === "Gemini";
  return { hasTitle: true, recognizedPrefix };
}

export function buildAccessibilityRemediation({ isMacOS273Plus, macosMajor, hostDisplayPath, rerunCommand }) {
  const targetHost = hostDisplayPath || "your terminal / IDE / MCP host app";
  if (isMacOS273Plus) {
    return [
      `Detected macOS 27.3+. Grant permission ONLY to the host app launching this bridge (${targetHost}):`,
      `1. Open System Settings -> Privacy & Security -> System & App Protection Override, and select "${targetHost}".`,
      `2. If app-specific access is offered, select only Gemini.app. Check Accessibility only if your system still presents that entry.`,
      `3. Do NOT grant Full Disk Access and do NOT run this bridge with sudo.`,
      `4. Restart "${targetHost}", then re-run: ${rerunCommand}`,
    ].join("\n");
  }
  return [
    `Grant Accessibility permission ONLY to the host app launching this bridge (${targetHost}):`,
    `1. Open System Settings -> Privacy & Security -> ${macosMajor === 27 ? "Device Control and Data Access (or Accessibility if shown)" : "Accessibility"}, and enable "${targetHost}".`,
    `2. Do NOT grant Full Disk Access and do NOT run this bridge with sudo.`,
    `3. Restart "${targetHost}", then re-run: ${rerunCommand}`,
  ].join("\n");
}

function defaultFindGeminiApp(deps = {}) {
  const existsSync = deps.existsSync || fs.existsSync;
  const runSync = deps.runSync || defaultRunSync;
  const homeDir = deps.homeDir || os.homedir();
  const candidates = [
    "/Applications/Gemini.app",
    path.join(homeDir, "Applications", "Gemini.app"),
  ];
  for (const appPath of candidates) {
    const plistPath = path.join(appPath, "Contents", "Info.plist");
    if (existsSync(plistPath)) {
      const bid = runSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", plistPath], { timeoutMs: 3000 });
      const ver = runSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", plistPath], { timeoutMs: 3000 });
      const bundleId = bid.status === 0 ? String(bid.stdout || "").trim() : "";
      const version = ver.status === 0 ? String(ver.stdout || "").trim() : "";
      if (!bundleId || bundleId === GEMINI_BUNDLE_ID) {
        return {
          installed: true,
          path: sanitizeHomePath(appPath, homeDir),
          bundleId: bundleId || GEMINI_BUNDLE_ID,
          version: version || "unknown",
        };
      }
    }
  }
  return { installed: false, path: "", bundleId: GEMINI_BUNDLE_ID, version: "" };
}

export async function runMcpStdioSmoke({ rootDir, nodeBin = process.execPath, timeoutMs = 8000 } = {}) {
  const serverPath = path.join(rootDir, "src", "server.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-bridge-doctor-"));
  const stateDir = path.join(tmpDir, "state");
  const receiptsDir = path.join(tmpDir, "receipts");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(receiptsDir, { recursive: true });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
      resolve(result);
    };

    const child = spawn(nodeBin, [serverPath], {
      env: {
        ...process.env,
        GEMINI_BRIDGE_STATE_DIR: stateDir,
        GEMINI_BRIDGE_RECEIPTS_DIR: receiptsDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdoutBuf = "";
    let stderrBuf = "";
    const responses = new Map();

    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      finish({ ok: false, code: "mcp_timeout", message: `MCP stdio handshake timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.id !== undefined) responses.set(msg.id, msg);
        } catch (err) {
          clearTimeout(timer);
          try { child.kill("SIGTERM"); } catch { /* ignore */ }
          finish({ ok: false, code: "mcp_stdout_polluted", message: `Non-JSON stdout frame during MCP handshake: ${err.message}` });
          return;
        }
      }
      if (responses.has(1) && responses.has(2)) {
        clearTimeout(timer);
        try { child.stdin.end(); } catch { /* ignore */ }
        const initMsg = responses.get(1);
        const listMsg = responses.get(2);
        const tools = Array.isArray(listMsg?.result?.tools) ? listMsg.result.tools.map((t) => t.name) : [];
        const missingTools = EXPECTED_MCP_TOOLS.filter((name) => !tools.includes(name));
        if (initMsg?.error || listMsg?.error) {
          finish({
            ok: false,
            code: "mcp_rpc_error",
            message: `MCP handshake returned JSON-RPC error`,
          });
        } else if (missingTools.length > 0) {
          finish({
            ok: false,
            code: "mcp_missing_tools",
            message: `MCP tools/list missing expected tools: ${missingTools.join(", ")}`,
          });
        } else {
          finish({
            ok: true,
            code: "ok",
            protocolVersion: initMsg?.result?.protocolVersion || "unknown",
            serverVersion: initMsg?.result?.serverInfo?.version || "unknown",
            tools,
          });
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      finish({ ok: false, code: "mcp_spawn_error", message: err.message });
    });

    child.on("close", (code) => {
      if (!settled) {
        clearTimeout(timer);
        finish({
          ok: false,
          code: "mcp_premature_exit",
          message: `MCP server exited with code ${code} before completing handshake${stderrBuf ? ` (${stderrBuf.trim().slice(0, 160)})` : ""}`,
        });
      }
    });

    const req1 = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "gemini-app-bridge-doctor", version: "1.0.0" },
      },
    });
    const req2 = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    child.stdin.write(`${req1}\n${req2}\n`);
  });
}

function defaultRunAxStatus(axBin, deps = {}) {
  const runSync = deps.runSync || defaultRunSync;
  const res = runSync(axBin, ["status"], { timeoutMs: 12000 });
  const rawOut = String(res.stdout || "").trim();
  if (!rawOut) {
    return {
      ok: false,
      exitCode: res.status ?? 1,
      code: "ax_empty_output",
      message: String(res.stderr || res.error?.message || "helper returned empty output").trim(),
      json: null,
    };
  }
  try {
    const parsed = JSON.parse(rawOut);
    return {
      ok: Boolean(parsed.ok),
      exitCode: res.status ?? 0,
      code: parsed.code || (parsed.ok ? "ok" : "ax_error"),
      message: parsed.message || "",
      json: parsed,
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: res.status ?? 1,
      code: "ax_invalid_json",
      message: `helper output is not valid JSON: ${err.message}`,
      json: null,
    };
  }
}

export async function runDoctor(options = {}, deps = {}) {
  const rootDir = options.rootDir || deps.rootDir || path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const env = deps.env || process.env;
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const homeDir = deps.homeDir || os.homedir();
  const runSync = deps.runSync || defaultRunSync;
  const existsSync = deps.existsSync || fs.existsSync;
  const statSync = deps.statSync || fs.statSync;
  const accessSync = deps.accessSync || fs.accessSync;
  const workspaces = Array.isArray(options.workspaces) ? options.workspaces.filter(Boolean) : [];
  const skipMcp = Boolean(options.skipMcp);
  const strict = Boolean(options.strict);
  const rerunCommand = options.rerunCommand || "./bin/gemini-app-mcp --doctor";

  const checks = [];
  const addCheck = (check) => {
    checks.push({
      id: check.id,
      name: check.name,
      status: check.status, // pass | warn | error | skip
      code: check.code,
      message: check.message,
      detail: check.detail || null,
      remediation: check.remediation || null,
      rerunCommand: check.rerunCommand || (check.status === "error" || check.status === "warn" ? rerunCommand : null),
    });
  };

  // 1. macOS & Architecture
  let macosInfo = { raw: "", major: 0, minor: 0, patch: 0, isMacOS273Plus: false };
  if (platform !== "darwin") {
    addCheck({
      id: "os_arch",
      name: "macOS & Architecture",
      status: "error",
      code: "unsupported_os",
      message: `Detected ${platform}/${arch}; macOS (darwin) is required for Apple Accessibility automation.`,
      remediation: "Run gemini-app-bridge on a macOS machine with Gemini.app installed.",
    });
  } else {
    const sw = deps.macosVersion !== undefined
      ? { status: 0, stdout: deps.macosVersion }
      : runSync("sw_vers", ["-productVersion"], { timeoutMs: 3000 });
    macosInfo = parseMacOSVersion(sw.status === 0 ? sw.stdout : "");
    addCheck({
      id: "os_arch",
      name: "macOS & Architecture",
      status: macosInfo.raw ? "pass" : "warn",
      code: macosInfo.raw ? "ok" : "macos_version_unknown",
      message: macosInfo.raw
        ? `macOS ${macosInfo.raw} (${arch})${macosInfo.isMacOS273Plus ? " — macOS 27.3+ permission rules apply" : ""}`
        : `macOS (${arch}), version could not be read via sw_vers`,
      detail: { platform, arch, macosVersion: macosInfo.raw || null, isMacOS273Plus: macosInfo.isMacOS273Plus },
    });
  }

  // 2. Node.js version
  const nodeMajor = parseNodeMajor(nodeVersion);
  if (nodeMajor >= 18) {
    addCheck({
      id: "node_version",
      name: "Node.js Runtime",
      status: "pass",
      code: "ok",
      message: `Node.js v${String(nodeVersion).replace(/^v/, "")} (>= 18 required)`,
    });
  } else {
    addCheck({
      id: "node_version",
      name: "Node.js Runtime",
      status: "error",
      code: "node_too_old",
      message: `Node.js v${nodeVersion} is unsupported (requires Node.js 18+).`,
      remediation: `Install Node.js 18+ (e.g. brew install node), then re-run: ${rerunCommand}`,
    });
  }

  // 3. swiftc / Xcode CLT
  const swiftCheck = deps.swiftVersion !== undefined
    ? { status: deps.swiftVersion ? 0 : 1, stdout: deps.swiftVersion || "" }
    : runSync("swiftc", ["--version"], { timeoutMs: 5000 });
  const swiftAvailable = swiftCheck.status === 0 && Boolean(String(swiftCheck.stdout || "").trim());
  const swiftLine = swiftAvailable ? String(swiftCheck.stdout).trim().split("\n")[0] : "";

  // 4. Helper binary status
  const axBinPath = env.GEMINI_BRIDGE_AX_BIN
    ? path.resolve(env.GEMINI_BRIDGE_AX_BIN)
    : path.join(rootDir, ".build", "gemini-ax");
  const axSrcPath = path.join(rootDir, "src", "gemini-ax.swift");

  let helperExists = false;
  let helperExecutable = false;
  let helperStale = false;
  try {
    if (existsSync(axBinPath)) {
      helperExists = true;
      try {
        accessSync(axBinPath, fs.constants.X_OK);
        helperExecutable = true;
      } catch {
        helperExecutable = false;
      }
      if (existsSync(axSrcPath)) {
        const binStat = statSync(axBinPath);
        const srcStat = statSync(axSrcPath);
        if (srcStat.mtimeMs > binStat.mtimeMs) {
          helperStale = true;
        }
      }
    }
  } catch {
    // keep defaults
  }

  if (swiftAvailable) {
    addCheck({
      id: "swift_clt",
      name: "swiftc / Xcode CLT",
      status: "pass",
      code: "ok",
      message: swiftLine,
    });
  } else {
    addCheck({
      id: "swift_clt",
      name: "swiftc / Xcode CLT",
      status: helperExists && helperExecutable ? "warn" : "error",
      code: "swiftc_missing",
      message: "swiftc (Xcode Command Line Tools) not found in PATH.",
      remediation: `Install Xcode Command Line Tools with: xcode-select --install\nThen re-run: ${rerunCommand}`,
    });
  }

  if (!helperExists || !helperExecutable) {
    addCheck({
      id: "ax_helper",
      name: "Native AX Helper (.build/gemini-ax)",
      status: "error",
      code: helperExists ? "ax_bin_not_executable" : "ax_bin_missing",
      message: helperExists
        ? `Helper exists at ${sanitizeHomePath(axBinPath, homeDir)} but is not executable.`
        : `Compiled helper not found at ${sanitizeHomePath(axBinPath, homeDir)}.`,
      remediation: `Run ./bin/gemini-app-mcp --init (or confirm and run ./bin/build.sh), then re-run: ${rerunCommand}`,
    });
  } else if (helperStale) {
    addCheck({
      id: "ax_helper",
      name: "Native AX Helper (.build/gemini-ax)",
      status: "warn",
      code: "ax_bin_outdated",
      message: `Helper at ${sanitizeHomePath(axBinPath, homeDir)} is older than src/gemini-ax.swift.`,
      remediation: `Rebuild helper with ./bin/build.sh (or ./bin/gemini-app-mcp --init), then re-run: ${rerunCommand}`,
    });
  } else {
    addCheck({
      id: "ax_helper",
      name: "Native AX Helper (.build/gemini-ax)",
      status: "pass",
      code: "ok",
      message: `Ready at ${sanitizeHomePath(axBinPath, homeDir)}`,
    });
  }

  // 5. Host application path
  const host = deps.hostInfo || detectHostApp({ runSync, env, homeDir });
  addCheck({
    id: "host_app",
    name: "Host Application (TCC Target)",
    status: host.ambiguous ? "warn" : "pass",
    code: host.ambiguous ? "host_app_ambiguous" : "ok",
    message: host.ambiguous
      ? `Detected process "${host.displayPath}" (${host.source}); verify which macOS terminal/IDE launches this bridge.`
      : `Detected host: ${host.displayPath}`,
    detail: { name: host.name, path: host.displayPath, bundleId: host.bundleId, source: host.source },
    remediation: host.ambiguous
      ? "When configuring MCP in Cursor, VS Code, Antigravity, Codex, Claude Code, or Terminal, grant Accessibility to that parent app."
      : null,
  });

  // 6. Gemini.app installation & process + 7. AXIsProcessTrusted
  const geminiInstall = deps.geminiInstall || (platform === "darwin" ? defaultFindGeminiApp({ existsSync, runSync, homeDir }) : { installed: false, path: "", version: "" });

  let axRes = null;
  if (platform === "darwin" && helperExists && helperExecutable) {
    axRes = deps.runAxStatus
      ? await deps.runAxStatus(axBinPath)
      : defaultRunAxStatus(axBinPath, { runSync });
  }
  const axJson = axRes?.json || null;
  const geminiRunning = axJson ? Boolean(axJson.geminiRunning) : null;

  if (!geminiInstall.installed) {
    addCheck({
      id: "gemini_app",
      name: "Gemini.app Installation & Process",
      status: "error",
      code: "gemini_not_installed",
      message: "Gemini.app (/Applications/Gemini.app or ~/Applications/Gemini.app) was not found.",
      remediation: `Install the official macOS Gemini desktop app (com.google.GeminiMacOS), sign in, and re-run: ${rerunCommand}`,
    });
  } else if (geminiRunning === false) {
    addCheck({
      id: "gemini_app",
      name: "Gemini.app Installation & Process",
      status: "error",
      code: "gemini_not_running",
      message: `Gemini.app (${geminiInstall.version}) is installed at ${geminiInstall.path}, but is not running.`,
      remediation: `Launch Gemini.app (open -a Gemini), open its main window, and re-run: ${rerunCommand}`,
    });
  } else if (geminiRunning === true) {
    addCheck({
      id: "gemini_app",
      name: "Gemini.app Installation & Process",
      status: "pass",
      code: "ok",
      message: `Gemini.app ${geminiInstall.version} installed (${geminiInstall.path}) and running`,
      detail: { version: geminiInstall.version, path: geminiInstall.path, running: true },
    });
  } else {
    addCheck({
      id: "gemini_app",
      name: "Gemini.app Installation & Process",
      status: "warn",
      code: "gemini_process_unverified",
      message: `Gemini.app ${geminiInstall.version} is installed at ${geminiInstall.path} (process state not verified because helper is unavailable).`,
      remediation: `Build the helper first, then re-run: ${rerunCommand}`,
    });
  }

  // 7. AXIsProcessTrusted — STRICTLY check axTrusted === true, NEVER treat ok=true as granted!
  let axTrusted = null;
  if (!axRes) {
    addCheck({
      id: "accessibility_permission",
      name: "macOS Accessibility (AXIsProcessTrusted)",
      status: "skip",
      code: "skipped_no_helper",
      message: "Skipped because native AX helper is not built or not on macOS.",
      remediation: `Build helper via ./bin/gemini-app-mcp --init or ./bin/build.sh, then re-run: ${rerunCommand}`,
    });
  } else if (!axJson) {
    addCheck({
      id: "accessibility_permission",
      name: "macOS Accessibility (AXIsProcessTrusted)",
      status: "error",
      code: axRes.code || "ax_probe_failed",
      message: `AX helper probe failed: ${axRes.message || "unknown error"}`,
      remediation: `Rebuild helper with ./bin/build.sh and re-run: ${rerunCommand}`,
    });
  } else if (axJson.axTrusted !== true) {
    axTrusted = false;
    addCheck({
      id: "accessibility_permission",
      name: "macOS Accessibility (AXIsProcessTrusted)",
      status: "error",
      code: "ax_not_trusted",
      message: `AXIsProcessTrusted() is FALSE (note: helper status ok=${String(axJson.ok)} does NOT mean Accessibility is granted).`,
      detail: { axTrusted: false, helperOk: Boolean(axJson.ok), isMacOS273Plus: macosInfo.isMacOS273Plus, host: host.displayPath },
      remediation: buildAccessibilityRemediation({
        isMacOS273Plus: macosInfo.isMacOS273Plus,
        macosMajor: macosInfo.major,
        hostDisplayPath: host.displayPath,
        rerunCommand,
      }),
    });
  } else {
    axTrusted = true;
    addCheck({
      id: "accessibility_permission",
      name: "macOS Accessibility (AXIsProcessTrusted)",
      status: "pass",
      code: "ok",
      message: "AXIsProcessTrusted() is TRUE for the current host process.",
      detail: { axTrusted: true, host: host.displayPath },
    });
  }

  // 8. Gemini window & observable login state (strictly NO private window titles/conversations in output)
  let hasWindow = false;
  let observableLogin = false;
  let uiLocaleHint = "unknown";

  if (axTrusted !== true || geminiRunning !== true) {
    addCheck({
      id: "gemini_window_login",
      name: "Gemini Window & Observable Login State",
      status: "skip",
      code: axTrusted === false ? "skipped_ax_not_trusted" : "skipped_gemini_not_running",
      message: axTrusted === false
        ? "Skipped until Accessibility permission (AXIsProcessTrusted=true) is granted."
        : "Skipped until Gemini.app is running.",
    });
  } else if (!axJson.hasWindow) {
    addCheck({
      id: "gemini_window_login",
      name: "Gemini Window & Observable Login State",
      status: "error",
      code: "no_window",
      message: "Gemini.app is running, but no main window is open.",
      remediation: `Open a Gemini window (open -a Gemini, or press Cmd+N in Gemini.app), verify you are signed in, and re-run: ${rerunCommand}`,
    });
  } else {
    hasWindow = true;
    const mode = String(axJson.mode || "unknown");
    const hasComposer = Boolean(axJson.inputDesc);
    const hasModelSelector = Boolean(axJson.modelButtonDesc);
    const hasFolderUi = Boolean(axJson.hasFolderButton || axJson.canOpenFolderMenu);
    const minimized = Boolean(axJson.minimized);
    observableLogin = hasComposer || mode === "chat" || mode === "task" || hasModelSelector || hasFolderUi;
    uiLocaleHint = detectUiLocaleHint(axJson.inputDesc, axJson.modelButtonDesc);

    if (!observableLogin) {
      addCheck({
        id: "gemini_window_login",
        name: "Gemini Window & Observable Login State",
        status: "error",
        code: "login_or_composer_not_observable",
        message: "Gemini window is open, but chat/task composer controls are not observable (you may be on a sign-in or onboarding screen).",
        detail: { hasWindow: true, minimized, mode, hasComposer: false },
        remediation: `Bring Gemini.app to the front, sign in to your Google account and dismiss any onboarding modal so the main chat/task input is visible, then re-run: ${rerunCommand}`,
      });
    } else if (minimized) {
      addCheck({
        id: "gemini_window_login",
        name: "Gemini Window & Observable Login State",
        status: "warn",
        code: "window_minimized",
        message: "Gemini window is minimized; background AX automation works best when the window is open (it does not need to stay focused).",
        detail: { hasWindow: true, minimized: true, mode, observableLogin: true },
        remediation: `Unminimize Gemini.app once (open -a Gemini), then re-run: ${rerunCommand}`,
      });
    } else {
      addCheck({
        id: "gemini_window_login",
        name: "Gemini Window & Observable Login State",
        status: "pass",
        code: "ok",
        message: `Main window open and signed-in workspace UI is observable (current mode: ${mode}).`,
        detail: { hasWindow: true, minimized: false, mode, observableLogin: true },
      });
    }
  }

  // 9. Language / Version UI compatibility
  if (axTrusted !== true || !hasWindow) {
    addCheck({
      id: "ui_compatibility",
      name: "UI Version & Language Compatibility",
      status: "skip",
      code: "skipped_no_window_or_ax",
      message: "Skipped until Accessibility is granted and a Gemini window is open.",
    });
  } else {
    const mode = String(axJson.mode || "unknown");
    const hasComposer = Boolean(axJson.inputDesc);
    const titleCheck = detectTitleSeparatorSupport(axJson.windowTitle || "");
    const versionMismatch = Boolean(
      geminiInstall.version &&
      geminiInstall.version !== "unknown" &&
      !geminiInstall.version.startsWith(`${TESTED_GEMINI_MAJOR_MINOR}.`)
    );

    if (!hasComposer && mode === "unknown") {
      addCheck({
        id: "ui_compatibility",
        name: "UI Version & Language Compatibility",
        status: "error",
        code: "ui_anchors_missing",
        message: `Key UI anchors (composer/mode) were not recognized on Gemini.app ${geminiInstall.version || "unknown"}.`,
        detail: { geminiVersion: geminiInstall.version || "unknown", testedLine: `${TESTED_GEMINI_MAJOR_MINOR}.x`, uiLocaleHint, mode },
        remediation: [
          "Gemini.app may have updated its Accessibility labels or you are using an untested UI locale/state.",
          "1. Ensure Gemini.app is on a normal chat or task screen (not Settings or a modal).",
          "2. Check README troubleshooting for UI compatibility and update src/gemini-ax.swift selectors if needed.",
          `3. Re-run: ${rerunCommand}`,
        ].join("\n"),
      });
    } else if (versionMismatch || mode === "unknown" || (titleCheck.hasTitle && !titleCheck.recognizedPrefix)) {
      const reasons = [];
      if (versionMismatch) reasons.push(`Gemini.app ${geminiInstall.version} differs from tested baseline ${TESTED_GEMINI_MAJOR_MINOR}.x`);
      if (mode === "unknown") reasons.push("current mode could not be classified (chat/task)");
      if (titleCheck.hasTitle && !titleCheck.recognizedPrefix) reasons.push("window title prefix does not match standard 'Gemini - / – / — ' format");
      addCheck({
        id: "ui_compatibility",
        name: "UI Version & Language Compatibility",
        status: "warn",
        code: "ui_compat_warning",
        message: `UI partially matched (${reasons.join("; ")}). Locale hint: ${uiLocaleHint}.`,
        detail: { geminiVersion: geminiInstall.version || "unknown", testedLine: `${TESTED_GEMINI_MAJOR_MINOR}.x`, uiLocaleHint, mode },
        remediation: `Run a minimal chat smoke test (./bin/gemini-app-mcp --dispatch --mode chat --task "Reply with OK" --wait 60) to confirm selectors work on this version.`,
      });
    } else {
      addCheck({
        id: "ui_compatibility",
        name: "UI Version & Language Compatibility",
        status: "pass",
        code: "ok",
        message: `UI anchors matched (Gemini.app ${geminiInstall.version || "unknown"}, locale hint: ${uiLocaleHint}, mode: ${mode}).`,
        detail: { geminiVersion: geminiInstall.version || "unknown", testedLine: `${TESTED_GEMINI_MAJOR_MINOR}.x`, uiLocaleHint, mode },
      });
    }
  }

  // 10. Project folder authorization
  const attachedCount = Array.isArray(axJson?.attachedFolders) ? axJson.attachedFolders.length : 0;
  if (workspaces.length > 0) {
    const invalidPaths = [];
    for (const ws of workspaces) {
      const resolved = path.resolve(ws);
      try {
        if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
          invalidPaths.push(sanitizeHomePath(ws, homeDir));
        }
      } catch {
        invalidPaths.push(sanitizeHomePath(ws, homeDir));
      }
    }
    if (invalidPaths.length > 0) {
      addCheck({
        id: "project_folder_auth",
        name: "Project Folder Authorization",
        status: "error",
        code: "invalid_workspace",
        message: `Specified --workspace path(s) do not exist or are not directories: ${invalidPaths.join(", ")}`,
        remediation: `Pass an existing local project directory path and re-run: ${rerunCommand} --workspace /path/to/your/project`,
      });
    } else if (axTrusted !== true || !hasWindow) {
      addCheck({
        id: "project_folder_auth",
        name: "Project Folder Authorization",
        status: "warn",
        code: "folder_auth_unverified",
        message: `Workspace directory exists locally, but Gemini folder authorization cannot be verified until Accessibility & Gemini window are ready.`,
        remediation: `Once Accessibility is granted, authorize ONLY this project folder once in Gemini App (Task mode -> Folder -> Add new folder...), then re-run: ${rerunCommand}`,
      });
    } else {
      const attachedList = Array.isArray(axJson?.attachedFolders) ? axJson.attachedFolders : [];
      const allVisibleAsChip = workspaces.every((ws) => {
        const base = path.basename(path.resolve(ws));
        return attachedList.some((chip) => String(chip) === base || String(chip).startsWith(`${base} +`));
      });
      if (allVisibleAsChip) {
        addCheck({
          id: "project_folder_auth",
          name: "Project Folder Authorization",
          status: "pass",
          code: "ok",
          message: `Workspace name matches a visible Gemini Task mode folder chip (${attachedCount} chip(s)); exact path authorization is checked at dispatch.`,
        });
      } else {
        addCheck({
          id: "project_folder_auth",
          name: "Project Folder Authorization",
          status: "warn",
          code: "folder_not_attached_currently",
          message: "Workspace exists locally, but is not currently shown as an attached chip (doctor is read-only and does not click Gemini's folder dropdown).",
          remediation: [
            "For task mode, authorize ONLY your target project directory once inside Gemini.app:",
            "1. Switch Gemini.app to Task mode -> click Folder -> Add new folder... -> select the project directory.",
            "2. Do NOT grant Full Disk Access or broad home directory access.",
            `3. Verify with a minimal task dispatch or re-run: ${rerunCommand} --workspace <your-project-dir>`,
          ].join("\n"),
        });
      }
    }
  } else if (axTrusted === true && hasWindow) {
    if (attachedCount > 0) {
      addCheck({
        id: "project_folder_auth",
        name: "Project Folder Authorization",
        status: "pass",
        code: "ok",
        message: `Gemini Task mode currently has ${attachedCount} visible project folder chip(s); exact path authorization is checked at dispatch.`,
      });
    } else {
      addCheck({
        id: "project_folder_auth",
        name: "Project Folder Authorization",
        status: "warn",
        code: "no_attached_folder_observed",
        message: "No attached project folder chip observed right now (chat/image/notebook work without folders; task mode requires authorizing each project folder once).",
        remediation: [
          "Before running task mode on a repo, authorize ONLY that project folder once in Gemini.app:",
          "Gemini.app -> Task mode -> Folder -> Add new folder... -> select your project directory.",
          `Optional: re-run with ${rerunCommand} --workspace /path/to/your/project`,
        ].join("\n"),
      });
    }
  } else {
    addCheck({
      id: "project_folder_auth",
      name: "Project Folder Authorization",
      status: "skip",
      code: "skipped_no_window_or_ax",
      message: "Skipped until Accessibility is granted and a Gemini window is open.",
    });
  }

  // 11. MCP stdio handshake / CLI minimal path
  if (skipMcp) {
    addCheck({
      id: "mcp_cli_smoke",
      name: "MCP stdio Handshake & CLI Path",
      status: "skip",
      code: "skipped_by_flag",
      message: "Skipped via --skip-mcp.",
    });
  } else {
    const mcpRes = deps.runMcpSmoke
      ? await deps.runMcpSmoke({ rootDir })
      : await runMcpStdioSmoke({ rootDir });
    if (mcpRes.ok) {
      addCheck({
        id: "mcp_cli_smoke",
        name: "MCP stdio Handshake & CLI Path",
        status: "pass",
        code: "ok",
        message: `MCP stdio initialize + tools/list passed (${(mcpRes.tools || []).length} tools, protocol ${mcpRes.protocolVersion || "unknown"}).`,
        detail: { protocolVersion: mcpRes.protocolVersion, tools: mcpRes.tools },
      });
    } else {
      addCheck({
        id: "mcp_cli_smoke",
        name: "MCP stdio Handshake & CLI Path",
        status: "error",
        code: mcpRes.code || "mcp_smoke_failed",
        message: mcpRes.message || "MCP stdio handshake failed.",
        remediation: `Check Node.js and src/server.mjs syntax, then re-run: ${rerunCommand}`,
      });
    }
  }

  // Compute summary & deterministic exit code
  const counts = { pass: 0, warn: 0, error: 0, skip: 0 };
  for (const c of checks) {
    if (counts[c.status] !== undefined) counts[c.status] += 1;
  }

  const overall = counts.error > 0 ? "error" : counts.warn > 0 ? "warn" : "pass";

  let exitCode = DOCTOR_EXIT_CODES.OK;
  if (counts.error > 0) {
    const errorIds = new Set(checks.filter((c) => c.status === "error").map((c) => c.id));
    const hasEnvErr = ["os_arch", "node_version", "swift_clt", "ax_helper", "gemini_app", "mcp_cli_smoke"].some((id) => errorIds.has(id));
    const hasPermErr = errorIds.has("accessibility_permission");
    const hasUiOrWsErr = ["gemini_window_login", "ui_compatibility", "project_folder_auth"].some((id) => errorIds.has(id));

    if (hasPermErr && !errorIds.has("os_arch") && !errorIds.has("node_version") && !errorIds.has("ax_helper")) {
      exitCode = DOCTOR_EXIT_CODES.PERMISSION_ERROR;
    } else if (hasEnvErr) {
      exitCode = DOCTOR_EXIT_CODES.ENV_ERROR;
    } else if (hasUiOrWsErr) {
      exitCode = DOCTOR_EXIT_CODES.UI_OR_WORKSPACE_ERROR;
    } else {
      exitCode = DOCTOR_EXIT_CODES.ENV_ERROR;
    }
  } else if (strict && counts.warn > 0) {
    exitCode = DOCTOR_EXIT_CODES.STRICT_WARN;
  }

  const ready = counts.error === 0 && axTrusted === true && hasWindow && observableLogin;

  return {
    schemaVersion: 1,
    ok: counts.error === 0,
    ready,
    exitCode,
    summary: {
      overall,
      ...counts,
      total: checks.length,
    },
    environment: {
      platform,
      arch,
      macosVersion: macosInfo.raw || null,
      isMacOS273Plus: macosInfo.isMacOS273Plus,
      nodeVersion: String(nodeVersion).replace(/^v/, ""),
      geminiAppVersion: geminiInstall.version || null,
      uiLocaleHint,
    },
    host: {
      name: host.name,
      path: host.displayPath,
      bundleId: host.bundleId,
      ambiguous: host.ambiguous,
    },
    checks,
    rerunCommand,
  };
}

export function formatDoctorReport(report) {
  const tagMap = {
    pass: "[PASS]",
    warn: "[WARN]",
    error: "[FAIL]",
    skip: "[SKIP]",
  };
  const lines = [];
  lines.push("gemini-app-bridge doctor");
  lines.push(`Overall: ${report.summary.overall.toUpperCase()} (pass=${report.summary.pass}, warn=${report.summary.warn}, fail=${report.summary.error}, skip=${report.summary.skip}, exitCode=${report.exitCode})`);
  lines.push("");

  for (const c of report.checks) {
    lines.push(`${tagMap[c.status] || "[INFO]"} ${c.name}: ${c.message}`);
    if (c.remediation && (c.status === "error" || c.status === "warn")) {
      for (const remLine of String(c.remediation).split("\n")) {
        lines.push(`       -> ${remLine}`);
      }
    }
  }

  lines.push("");
  if (report.ready) {
    lines.push("Ready! Next minimal test:");
    lines.push('  ./bin/gemini-app-mcp --dispatch --mode chat --task "Reply with only: BRIDGE_OK" --wait 60');
  } else {
    lines.push(`Fix the items above and re-run: ${report.rerunCommand}`);
  }
  return lines.join("\n");
}

export function buildClientSnippet(client, mcpBinPath) {
  const cmd = mcpBinPath;
  switch (String(client || "generic").toLowerCase()) {
    case "codex":
      return `codex mcp add gemini-app-bridge -- "${cmd}"`;
    case "claude":
      return `claude mcp add gemini-app-bridge "${cmd}"`;
    case "pi":
      return `pi mcp add gemini-app-bridge -- "${cmd}"`;
    case "antigravity":
    case "agy":
    case "generic":
    default:
      return JSON.stringify(
        {
          mcpServers: {
            "gemini-app-bridge": {
              command: cmd,
              args: [],
            },
          },
        },
        null,
        2
      );
  }
}

async function defaultConfirm(question, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) return false;
  const rl = readline.createInterface({ input, output });
  return new Promise((resolve) => {
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close();
      const norm = String(answer || "").trim().toLowerCase();
      resolve(norm === "y" || norm === "yes");
    });
  });
}

export async function runInit(options = {}, deps = {}) {
  const rootDir = options.rootDir || deps.rootDir || path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const yes = Boolean(options.yes);
  const client = options.client || "generic";
  const applySkill = Boolean(options.applySkill);
  const jsonMode = Boolean(options.json);
  const homeDir = deps.homeDir || os.homedir();
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const confirm = deps.confirm || defaultConfirm;
  const runSync = deps.runSync || defaultRunSync;
  const existsSync = deps.existsSync || fs.existsSync;
  const mkdirSync = deps.mkdirSync || fs.mkdirSync;
  const symlinkSync = deps.symlinkSync || fs.symlinkSync;
  const lstatSync = deps.lstatSync || fs.lstatSync;
  const write = deps.write || ((s) => process.stdout.write(s));

  const mcpBinPath = path.join(rootDir, "bin", "gemini-app-mcp");
  const buildScript = path.join(rootDir, "bin", "build.sh");
  const actionsTaken = [];
  const plannedActions = [];

  if (!jsonMode) {
    write("=== gemini-app-bridge interactive setup (--init) ===\n");
    write("Note: This wizard never requests sudo/passwords, never enables Full Disk Access, and never modifies files without your explicit confirmation.\n\n");
  }

  // Step 1: Preflight doctor
  let report = await runDoctor({ rootDir, workspaces: options.workspaces, skipMcp: options.skipMcp }, deps);
  if (!jsonMode) {
    write(formatDoctorReport(report) + "\n\n");
  }

  // Step 2: Build helper if missing or outdated (strictly confirmation-gated!)
  const helperCheck = report.checks.find((c) => c.id === "ax_helper");
  const swiftCheck = report.checks.find((c) => c.id === "swift_clt");
  const needsBuild = helperCheck && (helperCheck.status === "error" || helperCheck.code === "ax_bin_outdated");

  if (needsBuild && swiftCheck?.status === "pass") {
    plannedActions.push({ action: "build_helper", command: "./bin/build.sh" });
    let approved = false;
    if (yes) {
      approved = true;
    } else if (isTTY && !jsonMode) {
      approved = await confirm("Step 2: Build native Swift AX helper (.build/gemini-ax) using ./bin/build.sh?");
    }
    if (approved) {
      if (!jsonMode) write("Building .build/gemini-ax...\n");
      const res = runSync(buildScript, [], { timeoutMs: 120000 });
      if (res.status === 0) {
        actionsTaken.push({ action: "build_helper", status: "done" });
        if (!jsonMode) write("Helper built successfully.\n\n");
        // Re-run doctor after building helper to get live AX/Gemini status
        report = await runDoctor({ rootDir, workspaces: options.workspaces, skipMcp: options.skipMcp }, deps);
        if (!jsonMode) {
          write("=== Post-build diagnostic ===\n");
          write(formatDoctorReport(report) + "\n\n");
        }
      } else {
        actionsTaken.push({ action: "build_helper", status: "failed", detail: String(res.stderr || "").trim() });
        if (!jsonMode) write(`Helper build failed: ${String(res.stderr || "").trim()}\n\n`);
      }
    } else {
      actionsTaken.push({ action: "build_helper", status: "skipped_unconfirmed" });
      if (!jsonMode) {
        write("Skipped building helper (confirmation required). Re-run interactively or pass --yes to confirm.\n\n");
      }
    }
  }

  // Step 3: Accessibility guidance (manual only; optional confirmation-gated System Settings open)
  const axCheck = report.checks.find((c) => c.id === "accessibility_permission");
  if (axCheck && axCheck.status === "error" && axCheck.code === "ax_not_trusted") {
    plannedActions.push({ action: "open_accessibility_settings", manual: true });
    if (!jsonMode) {
      write("=== Step 3: macOS Accessibility Permission (Manual) ===\n");
      write(`${axCheck.remediation}\n\n`);
    }
    if (isTTY && !jsonMode && !yes) {
      const openNow = await confirm("Open macOS privacy settings now? Follow the version-specific permission instructions above.");
      if (openNow) {
        runSync("open", [report.environment.isMacOS273Plus ? "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension" : "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"], { timeoutMs: 5000 });
        actionsTaken.push({ action: "open_accessibility_settings", status: "done" });
      } else {
        actionsTaken.push({ action: "open_accessibility_settings", status: "skipped_unconfirmed" });
      }
    }
  }

  // Step 4: Optional Skill symlink (strictly confirmation-gated!)
  const skillSrc = path.join(rootDir, "skills", "gemini-bridge");
  const skillTargetDir = path.join(homeDir, ".agents", "skills");
  const skillTarget = path.join(skillTargetDir, "gemini-bridge");
  let skillExists = false;
  try {
    lstatSync(skillTarget);
    skillExists = true;
  } catch {
    skillExists = false;
  }

  if (existsSync(skillSrc) && !skillExists) {
    plannedActions.push({ action: "install_skill_symlink", target: sanitizeHomePath(skillTarget, homeDir) });
    let approveSkill = false;
    if (applySkill && yes) {
      approveSkill = true;
    } else if (isTTY && !jsonMode) {
      approveSkill = await confirm(`Step 4 (Optional): Link skill to ${sanitizeHomePath(skillTarget, homeDir)}?`);
    }
    if (approveSkill) {
      mkdirSync(skillTargetDir, { recursive: true });
      symlinkSync(skillSrc, skillTarget);
      actionsTaken.push({ action: "install_skill_symlink", status: "done", target: sanitizeHomePath(skillTarget, homeDir) });
      if (!jsonMode) write(`Linked skill -> ${sanitizeHomePath(skillTarget, homeDir)}\n\n`);
    } else {
      actionsTaken.push({ action: "install_skill_symlink", status: "skipped_unconfirmed" });
    }
  }

  // Step 5: Print MCP client config snippet & first minimal tests
  const snippet = buildClientSnippet(client, mcpBinPath);
  const nextCommands = {
    doctor: "./bin/gemini-app-mcp --doctor",
    minimalChatTest: './bin/gemini-app-mcp --dispatch --mode chat --task "Reply with only: BRIDGE_OK" --wait 60',
    followUpTest: './bin/gemini-app-mcp --revise --task-id YOUR_TASK_ID --feedback "Now reply with: FOLLOWUP_OK" --wait 60',
    taskModeTest: './bin/gemini-app-mcp --dispatch --mode task --workspace /path/to/your/project --task "Create a test note in receipts/" --wait 120',
  };

  if (!jsonMode) {
    write(`=== MCP Client Configuration (${client}) ===\n`);
    write(`${snippet}\n\n`);
    write("=== Recommended Verification Sequence ===\n");
    write(`1. Re-run doctor:        ${nextCommands.doctor}\n`);
    write(`2. Minimal chat test:    ${nextCommands.minimalChatTest}\n`);
    write(`3. Same-session revise:  ${nextCommands.followUpTest}\n`);
    write(`4. Task mode (after authorizing 1 project folder in Gemini.app):\n   ${nextCommands.taskModeTest}\n`);
  }

  return {
    ok: report.ok,
    ready: report.ready,
    exitCode: report.exitCode,
    plannedActions,
    actionsTaken,
    client,
    mcpSnippet: snippet,
    nextCommands,
    doctor: report,
  };
}
