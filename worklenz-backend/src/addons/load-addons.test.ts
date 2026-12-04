import fs from "fs";
import os from "os";
import path from "path";
import type { Express } from "express";
import { loadAddonRouters, resolveAddonDir, startAddonJobs, startAddonWorkers, stopAddonWorkers } from "./load-addons";

describe("resolveAddonDir", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "worklenz-addons-"));
    fs.mkdirSync(path.join(root, "backend"));
    jest.spyOn(process, "cwd").mockReturnValue(path.join(root, "backend"));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("finds an add-on in the private add-on repository", () => {
    const addonDir = path.join(root, "addons", "worklenz-addons", "test-addon");
    fs.mkdirSync(addonDir, { recursive: true });
    expect(resolveAddonDir("test-addon")).toBe(addonDir);
  });

  it("prefers the private add-on repository over a directly installed copy", () => {
    const direct = path.join(root, "addons", "test-addon");
    fs.mkdirSync(direct, { recursive: true });
    const nested = path.join(root, "addons", "worklenz-addons", "test-addon");
    fs.mkdirSync(nested, { recursive: true });
    expect(resolveAddonDir("test-addon")).toBe(nested);
  });

  it("returns null for a missing add-on", () => {
    expect(resolveAddonDir("missing-test-addon")).toBeNull();
  });
});

describe("add-on opt-in entry points", () => {
  it("mounts public endpoints and runs lifecycle only for an enabled add-on", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "worklenz-addon-entry-"));
    const addon = path.join(root, "addons", "test-entry");
    fs.mkdirSync(path.join(addon, "backend"), { recursive: true });
    fs.writeFileSync(path.join(addon, "manifest.json"), JSON.stringify({
      id: "test-entry", backend: { publicRoutes: true, webhookRoutes: true, lifecycle: true },
    }));
    fs.writeFileSync(path.join(addon, "backend", "routes.js"), `
      const router = () => {};
      module.exports = { default: router, publicRouter: router, webhookRouter: router,
        start: () => { global.__addonStart = true; }, stop: () => { global.__addonStop = true; } };
    `);
    const globals = global as typeof globalThis & { __addonStart?: boolean; __addonStop?: boolean };
    const previous = process.env.ENABLED_ADDONS;
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(root);
    const use = jest.fn();
    const app = { use } as unknown as Express;
    try {
      process.env.ENABLED_ADDONS = "";
      loadAddonRouters(app);
      expect(use).not.toHaveBeenCalled();
      process.env.ENABLED_ADDONS = "test-entry";
      loadAddonRouters(app);
      expect(use.mock.calls.map(call => call[0])).toEqual([
        "/api/v1/addons/test-entry", "/public/addons/test-entry", "/webhook/addons/test-entry",
      ]);
      startAddonWorkers();
      await Promise.resolve();
      expect(globals.__addonStart).toBe(true);
      await stopAddonWorkers();
      expect(globals.__addonStop).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ENABLED_ADDONS;
      else process.env.ENABLED_ADDONS = previous;
      delete globals.__addonStart;
      delete globals.__addonStop;
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("starts a job without the lifecycle flag only through startAddonJobs", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "worklenz-addon-job-"));
    const addon = path.join(root, "addons", "test-job");
    fs.mkdirSync(path.join(addon, "backend"), { recursive: true });
    fs.writeFileSync(path.join(addon, "backend", "routes.js"), `
      module.exports = { default: () => {},
        start: () => { global.__addonJobRuns = (global.__addonJobRuns || 0) + 1; } };
    `);
    const globals = global as typeof globalThis & { __addonJobRuns?: number };
    const previous = process.env.ENABLED_ADDONS;
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(root);
    try {
      process.env.ENABLED_ADDONS = "test-job";
      loadAddonRouters({ use: jest.fn() } as unknown as Express);
      startAddonWorkers();
      await Promise.resolve();
      expect(globals.__addonJobRuns).toBeUndefined();
      startAddonJobs();
      expect(globals.__addonJobRuns).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.ENABLED_ADDONS;
      else process.env.ENABLED_ADDONS = previous;
      delete globals.__addonJobRuns;
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("add-on worker shutdown", () => {
  it("waits for a pending start before calling stop", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "worklenz-addon-slow-"));
    const addon = path.join(root, "addons", "test-slow");
    fs.mkdirSync(path.join(addon, "backend"), { recursive: true });
    fs.writeFileSync(path.join(addon, "manifest.json"), JSON.stringify({ id: "test-slow", backend: { lifecycle: true } }));
    fs.writeFileSync(path.join(addon, "backend", "routes.js"), `
      const events = [];
      module.exports = { default: () => {}, events,
        start: () => new Promise(resolve => setTimeout(() => { events.push("started"); resolve(); }, 20)),
        stop: () => { events.push("stopped"); } };
    `);
    const previous = process.env.ENABLED_ADDONS;
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(root);
    try {
      process.env.ENABLED_ADDONS = "test-slow";
      loadAddonRouters({ use: jest.fn() } as unknown as Express);
      startAddonWorkers();
      await stopAddonWorkers();
      const { events } = require(path.join(addon, "backend", "routes.js"));
      expect(events.slice(-2)).toEqual(["started", "stopped"]);
    } finally {
      if (previous === undefined) delete process.env.ENABLED_ADDONS;
      else process.env.ENABLED_ADDONS = previous;
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("waits for the other workers when one fails to stop", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "worklenz-addon-stop-"));
    const writeAddon = (id: string, source: string) => {
      const addon = path.join(root, "addons", id);
      fs.mkdirSync(path.join(addon, "backend"), { recursive: true });
      fs.writeFileSync(path.join(addon, "manifest.json"), JSON.stringify({ id, backend: { lifecycle: true } }));
      fs.writeFileSync(path.join(addon, "backend", "routes.js"), source);
      return path.join(addon, "backend", "routes.js");
    };
    writeAddon("test-failing", `module.exports = { default: () => {}, start: () => {},
      stop: () => { throw new Error("stop failed"); } };`);
    const slow = writeAddon("test-draining", `const events = [];
      module.exports = { default: () => {}, events, start: () => {},
        stop: () => new Promise(resolve => setTimeout(() => { events.push("stopped"); resolve(); }, 20)) };`);
    const previous = process.env.ENABLED_ADDONS;
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(root);
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      process.env.ENABLED_ADDONS = "test-failing,test-draining";
      loadAddonRouters({ use: jest.fn() } as unknown as Express);
      startAddonWorkers();
      await stopAddonWorkers();
      expect(require(slow).events).toEqual(["stopped"]);
    } finally {
      if (previous === undefined) delete process.env.ENABLED_ADDONS;
      else process.env.ENABLED_ADDONS = previous;
      error.mockRestore();
      cwd.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
