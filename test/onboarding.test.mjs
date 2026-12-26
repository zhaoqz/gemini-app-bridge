import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  DOCTOR_EXIT_CODES,
  parseMacOSVersion,
  detectHostApp,
  runDoctor,
  formatDoctorReport,
  runInit,
  buildClientSnippet,
} from "../src/onboarding.mjs";

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function makeHealthyDeps(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-onboarding-test-"));
  const binPath = path.join(tmpDir, "gemini-ax");
  const srcPath = path.join(tmpDir, "src", "gemini-ax.swift");
  const wsDir = path.join(tmpDir, "my-project");
  fs.mkdirSync(path.dirname(srcPath), { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(srcPath, "// swift source", "utf8");
  fs.writeFileSync(binPath, "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
  // Ensure bin mtime >= src mtime
  const now = new Date();
  fs.utimesSync(srcPath, now, new Date(now.getTime() - 5000));
  fs.utimesSync(binPath, now, now);

  const deps = {
    rootDir: tmpDir,
    platform: "darwin",
    arch: "arm64",
    nodeVersion: "22.12.0",
    macosVersion: "27.3",
    swiftVersion: "Apple Swift version 6.4.4",
    env: { GEMINI_BRIDGE_AX_BIN: binPath },
    homeDir: "/Users/exampleuser",
    hostInfo: {
      name: "iTerm2",
      bundlePath: "/Applications/iTerm.app",
      executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
      displayPath: "/Applications/iTerm.app",
      bundleId: "com.googlecode.iterm2",
      source: "process_tree",
      ambiguous: false,
    },
    geminiInstall: {
      installed: true,
      path: "/Applications/Gemini.app",
      bundleId: "com.google.GeminiMacOS",
      version: "1.159.5.1849",
    },
    runAxStatus: async () => ({
      ok: true,
      exitCode: 0,
      code: "ok",
      json: {
        ok: true,
        axTrusted: true,
        geminiRunning: true,
        hasWindow: true,
        minimized: false,
        windowTitle: "Gemini — SECRET_PRIVATE_CHAT_TITLE_XYZ",
        mode: "task",
        inputDesc: "分配任务",
        modelButtonDesc: "思考",
        hasFolderButton: true,
        canOpenFolderMenu: true,
        attachedFolders: ["my-project"],
        topConversations: [{ id: "c_secret123", desc: "SECRET_PRIVATE_CONVO_999" }],
        notebooks: [{ id: "nb_secret", desc: "SECRET_PRIVATE_NOTEBOOK_888" }],
      },
    }),
    runMcpSmoke: async () => ({
      ok: true,
      code: "ok",
      protocolVersion: "2024-11-05",
      tools: ["gemini_status", "gemini_dispatch", "gemini_wait", "gemini_revise"],
    }),
    ...overrides,
  };

  return {
    deps,
    tmpDir,
    wsDir,
    binPath,
    srcPath,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

test("parseMacOSVersion accurately detects macOS 27.3+ vs older macOS", () => {
  assert.equal(parseMacOSVersion("27.3").isMacOS273Plus, true);
  assert.equal(parseMacOSVersion("27.3.1").isMacOS273Plus, true);
  assert.equal(parseMacOSVersion("28.0").isMacOS273Plus, true);
  assert.equal(parseMacOSVersion("27.2.9").isMacOS273Plus, false);
  assert.equal(parseMacOSVersion("15.4.1").isMacOS273Plus, false);
  assert.equal(parseMacOSVersion("").isMacOS273Plus, false);
});

test("detectHostApp resolves .app bundle from process tree and sanitizes home path", () => {
  const fakePs = {
    100: "90 /opt/homebrew/bin/node",
    90: "50 /Users/exampleuser/Applications/Cursor.app/Contents/MacOS/Cursor",
    50: "1 /sbin/launchd",
  };
  const host = detectHostApp({
    pid: 100,
    homeDir: "/Users/exampleuser",
    env: {},
    runSync: (_cmd, args) => {
      const pid = Number(args[args.length - 1]);
      return { status: 0, stdout: fakePs[pid] || "" };
    },
  });
  assert.equal(host.name, "Cursor");
  assert.equal(host.displayPath, "~/Applications/Cursor.app");
  assert.equal(host.ambiguous, false);
});

test("runDoctor passes completely on healthy macOS environment and NEVER leaks private titles/conversations", async () => {
  const env = makeHealthyDeps();
  try {
    const report = await runDoctor({ workspaces: [env.wsDir] }, env.deps);
    assert.equal(report.ok, true);
    assert.equal(report.ready, true);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.OK);
    assert.equal(report.summary.overall, "pass");
    assert.equal(report.summary.error, 0);

    const serialized = JSON.stringify(report);
    const formatted = formatDoctorReport(report);
    for (const secret of ["SECRET_PRIVATE_CHAT_TITLE_XYZ", "SECRET_PRIVATE_CONVO_999", "SECRET_PRIVATE_NOTEBOOK_888", "c_secret123"]) {
      assert.equal(serialized.includes(secret), false, `JSON report must not leak ${secret}`);
      assert.equal(formatted.includes(secret), false, `Text report must not leak ${secret}`);
    }
  } finally {
    env.cleanup();
  }
});

test("runDoctor NEVER treats helper ok=true as Accessibility granted; emits exitCode=3 and macOS 27.3+ vs older guidance", async () => {
  const env273 = makeHealthyDeps({
    macosVersion: "27.3",
    runAxStatus: async () => ({
      ok: true,
      exitCode: 0,
      code: "ok",
      json: { ok: true, axTrusted: false, geminiRunning: true },
    }),
  });
  try {
    const report = await runDoctor({}, env273.deps);
    assert.equal(report.ok, false);
    assert.equal(report.ready, false);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.PERMISSION_ERROR);
    const axCheck = report.checks.find((c) => c.id === "accessibility_permission");
    assert.equal(axCheck.status, "error");
    assert.equal(axCheck.code, "ax_not_trusted");
    assert.match(axCheck.remediation, /System & App Protection Override/);
    assert.match(axCheck.remediation, /Do NOT grant Full Disk Access/);
    assert.match(axCheck.remediation, /--doctor/);
  } finally {
    env273.cleanup();
  }

  const envOld = makeHealthyDeps({
    macosVersion: "15.4",
    runAxStatus: async () => ({
      ok: true,
      exitCode: 0,
      code: "ok",
      json: { ok: true, axTrusted: false, geminiRunning: true },
    }),
  });
  try {
    const report = await runDoctor({}, envOld.deps);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.PERMISSION_ERROR);
    const axCheck = report.checks.find((c) => c.id === "accessibility_permission");
    assert.equal(axCheck.status, "error");
    assert.match(axCheck.remediation, /Privacy & Security -> Accessibility/);
    assert.doesNotMatch(axCheck.remediation, /System & App Protection Override/);
  } finally {
    envOld.cleanup();
  }
});

test("runDoctor handles environment failure branches (non-macOS, old Node, missing helper/swiftc, MCP failure)", async () => {
  const envLinux = makeHealthyDeps({ platform: "linux", arch: "x64", nodeVersion: "16.20.0", swiftVersion: "" });
  try {
    const report = await runDoctor({}, envLinux.deps);
    assert.equal(report.ok, false);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.ENV_ERROR);
    assert.equal(report.checks.find((c) => c.id === "os_arch").status, "error");
    assert.equal(report.checks.find((c) => c.id === "node_version").status, "error");
  } finally {
    envLinux.cleanup();
  }

  const envMcpFail = makeHealthyDeps({
    runMcpSmoke: async () => ({ ok: false, code: "mcp_stdout_polluted", message: "Non-JSON stdout" }),
  });
  try {
    const report = await runDoctor({}, envMcpFail.deps);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.ENV_ERROR);
    assert.equal(report.checks.find((c) => c.id === "mcp_cli_smoke").status, "error");
  } finally {
    envMcpFail.cleanup();
  }
});

test("runDoctor handles no-window, unobservable login, UI version drift, invalid workspace, and --strict", async () => {
  const envNoWin = makeHealthyDeps({
    runAxStatus: async () => ({
      ok: true,
      exitCode: 0,
      json: { ok: true, axTrusted: true, geminiRunning: true, hasWindow: false },
    }),
  });
  try {
    const report = await runDoctor({}, envNoWin.deps);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.UI_OR_WORKSPACE_ERROR);
    const winCheck = report.checks.find((c) => c.id === "gemini_window_login");
    assert.equal(winCheck.status, "error");
    assert.equal(winCheck.code, "no_window");
    assert.match(winCheck.remediation, /open -a Gemini/);
  } finally {
    envNoWin.cleanup();
  }

  const envNoLogin = makeHealthyDeps({
    runAxStatus: async () => ({
      ok: true,
      exitCode: 0,
      json: { ok: true, axTrusted: true, geminiRunning: true, hasWindow: true, mode: "unknown", inputDesc: "", modelButtonDesc: "" },
    }),
  });
  try {
    const report = await runDoctor({}, envNoLogin.deps);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.UI_OR_WORKSPACE_ERROR);
    assert.equal(report.checks.find((c) => c.id === "gemini_window_login").code, "login_or_composer_not_observable");
  } finally {
    envNoLogin.cleanup();
  }

  const envDrift = makeHealthyDeps({
    geminiInstall: { installed: true, path: "/Applications/Gemini.app", bundleId: "com.google.GeminiMacOS", version: "2.0.1" },
  });
  try {
    const report = await runDoctor({ workspaces: [envDrift.wsDir], strict: true }, envDrift.deps);
    assert.equal(report.summary.overall, "warn");
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.STRICT_WARN);
    assert.equal(report.checks.find((c) => c.id === "ui_compatibility").status, "warn");
  } finally {
    envDrift.cleanup();
  }

  const envBadWs = makeHealthyDeps();
  try {
    const report = await runDoctor({ workspaces: ["/nonexistent/path/for/doctor/check"] }, envBadWs.deps);
    assert.equal(report.exitCode, DOCTOR_EXIT_CODES.UI_OR_WORKSPACE_ERROR);
    assert.equal(report.checks.find((c) => c.id === "project_folder_auth").code, "invalid_workspace");
  } finally {
    envBadWs.cleanup();
  }
});

test("runInit NEVER builds helper or writes skill symlink without explicit user confirmation", async () => {
  const env = makeHealthyDeps();
  fs.unlinkSync(env.binPath); // simulate missing helper
  let buildCalled = false;
  let symlinkCalled = false;

  try {
    // 1. Non-interactive without --yes => must NOT build or symlink
    const dryRes = await runInit(
      { rootDir: env.tmpDir, client: "claude", json: true },
      {
        ...env.deps,
        isTTY: false,
        runSync: (cmd, args) => {
          if (String(cmd).endsWith("build.sh")) buildCalled = true;
          return { status: 0, stdout: "" };
        },
        symlinkSync: () => { symlinkCalled = true; },
      }
    );
    assert.equal(buildCalled, false);
    assert.equal(symlinkCalled, false);
    assert.ok(dryRes.actionsTaken.some((a) => a.action === "build_helper" && a.status === "skipped_unconfirmed"));

    // 2. Interactive with explicit user confirmation "true" => builds helper
    const confirmRes = await runInit(
      { rootDir: env.tmpDir, client: "codex", json: false },
      {
        ...env.deps,
        isTTY: true,
        write: () => {},
        confirm: async (q) => q.includes("Build native Swift AX helper"),
        runSync: (cmd) => {
          if (String(cmd).endsWith("build.sh")) {
            buildCalled = true;
            fs.writeFileSync(env.binPath, "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
          }
          return { status: 0, stdout: "" };
        },
        symlinkSync: () => { symlinkCalled = true; },
      }
    );
    assert.equal(buildCalled, true);
    assert.equal(symlinkCalled, false);
    assert.ok(confirmRes.actionsTaken.some((a) => a.action === "build_helper" && a.status === "done"));
    assert.match(buildClientSnippet("codex", "/abs/bin/gemini-app-mcp"), /codex mcp add gemini-app-bridge/);
  } finally {
    env.cleanup();
  }
});

test("CLI --help and --doctor --json work cleanly without triggering helper auto-build", () => {
  const helpRes = spawnSync(process.execPath, [path.join(ROOT_DIR, "src", "server.mjs"), "--help"], {
    encoding: "utf8",
  });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--doctor/);
  assert.match(helpRes.stdout, /--init/);
  assert.match(helpRes.stdout, /--dispatch/);

  const missingBin = path.join(os.tmpdir(), `nonexistent-gemini-ax-${Date.now()}`);
  const docRes = spawnSync(
    process.execPath,
    [path.join(ROOT_DIR, "src", "server.mjs"), "--doctor", "--json", "--skip-mcp"],
    {
      encoding: "utf8",
      env: { ...process.env, GEMINI_BRIDGE_AX_BIN: missingBin },
    }
  );
  assert.equal(docRes.status, DOCTOR_EXIT_CODES.ENV_ERROR);
  const parsed = JSON.parse(docRes.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.checks.find((c) => c.id === "ax_helper").code, "ax_bin_missing");
});
