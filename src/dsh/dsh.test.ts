import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentStorageDir } from "../../server/data-source";
import { createRenderUiTool } from "../../server/render-tool";
import { REPAIR_MARKER } from "../../shared/fallback";
import { fileAddressFor } from "./file-address";
import { allowOwnerRequest, isOriginAllowed } from "./owner-admission";
import { apply, buildRpcHandlers, createApiHandler } from "./server";
import { SettingsStore } from "./settings-store";
import { createWebLookups } from "../../server/web/lookups";
import { parseFolders } from "../../shared/settings";

const cleanupDirs: string[] = [];

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function createMockRes() {
  let statusCode = 0;
  let headers: Record<string, string> = {};
  let body = "";
  const res = {
    writeHead(status: number, hdrs?: Record<string, string>) {
      statusCode = status;
      headers = hdrs ?? {};
      return res;
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
      return res;
    },
  } as unknown as ServerResponse;
  return {
    res,
    result: () => ({ status: statusCode, headers, json: body ? JSON.parse(body) : null }),
  };
}

describe("dsh owner-admission & origin checks", () => {
  it("fails closed when connection is absent, throws, returns async, or lacks owner role", () => {
    const req = { headers: {} } as IncomingMessage;

    const r1 = createMockRes();
    expect(allowOwnerRequest(undefined, req, r1.res)).toBe(false);
    expect(r1.result().status).toBe(503);

    const asyncCtx = { connection: { admit: () => Promise.resolve({ peer: { principal: { kind: "owner" } } }) } };
    const r2 = createMockRes();
    expect(allowOwnerRequest(asyncCtx, req, r2.res)).toBe(false);
    expect(r2.result().status).toBe(503);

    const rejectCtx = { connection: { admit: () => ({ rejection: 401 }) } };
    const r3 = createMockRes();
    expect(allowOwnerRequest(rejectCtx, req, r3.res)).toBe(false);
    expect(r3.result().status).toBe(401);

    const guestCtx = { connection: { admit: () => ({ peer: { principal: { kind: "guest" } } }) } };
    const r4 = createMockRes();
    expect(allowOwnerRequest(guestCtx, req, r4.res)).toBe(false);
    expect(r4.result().status).toBe(403);

    const ownerCtx = { connection: { admit: () => ({ peer: { principal: { kind: "owner" } } }) } };
    const r5 = createMockRes();
    expect(allowOwnerRequest(ownerCtx, req, r5.res)).toBe(true);
    expect(r5.result().status).toBe(0);
  });

  it("allows loopback, app:, null, matching Host, and rejects foreign origins", () => {
    expect(isOriginAllowed({ headers: {} } as IncomingMessage)).toBe(true);
    expect(isOriginAllowed({ headers: { origin: "null" } } as IncomingMessage)).toBe(true);
    expect(isOriginAllowed({ headers: { origin: "app://dsh-desktop" } } as IncomingMessage)).toBe(true);
    expect(isOriginAllowed({ headers: { origin: "http://127.0.0.1:4321", host: "127.0.0.1:4321" } } as IncomingMessage)).toBe(true);
    expect(isOriginAllowed({ headers: { origin: "http://localhost:5173", host: "127.0.0.1:4321" } } as IncomingMessage)).toBe(true);
    expect(isOriginAllowed({ headers: { origin: "https://evil.example", host: "127.0.0.1:4321" } } as IncomingMessage)).toBe(false);
  });
});

describe("dsh settings-store", () => {
  it("persists settings to disk and preserves them over defaults", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-genui-settings-"));
    cleanupDirs.push(dir);
    const settingsFile = path.join(dir, "genui", "settings.json");

    const store = new SettingsStore({ autoInstructions: false }, settingsFile);
    expect(store.read().autoInstructions).toBe(false);
    expect(store.read().autoRepair).toBe(true);

    const saved = store.save({ extraFolders: "~/scratch,/tmp/data", webLookups: false });
    expect(saved.webLookups).toBe(false);
    expect(parseFolders(saved.extraFolders)).toEqual(["~/scratch", "/tmp/data"]);

    const reloaded = new SettingsStore({ autoRepair: true, webLookups: true }, settingsFile);
    expect(reloaded.read().webLookups).toBe(false);
    expect(reloaded.read().extraFolders).toBe("~/scratch,/tmp/data");
  });
});

describe("dsh HTTP RPC handler & thread storage", () => {
  it("serves owner-authenticated RPCs and enforces auth/origin/validation", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-genui-http-"));
    cleanupDirs.push(dir);

    const sessionId = `sess_test_${Date.now()}`;
    const storageRoot = agentStorageDir(sessionId);
    cleanupDirs.push(storageRoot);
    await mkdir(storageRoot, { recursive: true });
    await writeFile(path.join(storageRoot, "metrics.json"), JSON.stringify([{ ok: true, v: 42 }]), "utf8");

    const store = new SettingsStore({}, path.join(dir, "settings.json"));
    const lookups = createWebLookups(async () => false, () => false);
    const handlers = buildRpcHandlers({
      bridge: { resolveAgentCwd: async () => dir },
      store,
      syncSettings: () => undefined,
      lookups,
      getAgentsService: () => undefined,
    });

    let allow = false;
    const mockCtx = {
      connection: {
        admit: () =>
          allow
            ? { peer: { principal: { kind: "owner" } } }
            : { rejection: 401 },
      },
    };
    const handler = createApiHandler(mockCtx, handlers);
    const srv = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));

    try {
      const addr = srv.address();
      if (!addr || typeof addr === "string") throw new Error("unexpected server addr");
      const url = `http://127.0.0.1:${addr.port}/genui/api`;

      // 1. Rejects unauthenticated
      const unauth = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "genui.gallery_list", input: {} }),
      });
      expect(unauth.status).toBe(401);

      // 2. Rejects foreign origin
      allow = true;
      const badOrigin = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" },
        body: JSON.stringify({ method: "genui.gallery_list", input: {} }),
      });
      expect(badOrigin.status).toBe(403);

      // 3. Reads gallery list
      const galleryRes = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "genui.gallery_list", input: {} }),
      });
      expect(galleryRes.status).toBe(200);
      const galleryJson = (await galleryRes.json()) as { ok: boolean; data: { names: string[] } };
      expect(galleryJson.ok).toBe(true);
      expect(galleryJson.data.names).toContain("Card.ui");

      // 4. Reads $DSH_THREAD_STORAGE & $BB_THREAD_STORAGE files
      for (const p of ["$DSH_THREAD_STORAGE/metrics.json", "$BB_THREAD_STORAGE/metrics.json"]) {
        const loadRes = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method: "genui.load_data", input: { agentId: sessionId, path: p } }),
        });
        expect(loadRes.status).toBe(200);
        const loadJson = (await loadRes.json()) as { ok: boolean; data: { ok: boolean } };
        expect(loadJson.data.ok).toBe(true);
      }

      // 5. Validation & unknown RPC
      const badInput = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "genui.check_ui", input: { agentId: sessionId, spec: "" } }),
      });
      expect(badInput.status).toBe(400);

      const unknownMethod = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "genui.nonexistent", input: {} }),
      });
      expect(unknownMethod.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe("dsh render_ui tool & Cordis apply() wiring", () => {
  it("validates specs using exec.agent.session.id and rejects broken/actions-only specs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-genui-tool-"));
    cleanupDirs.push(dir);
    await writeFile(path.join(dir, "rows.json"), JSON.stringify([{ k: "a", v: 1 }]), "utf8");

    const tool = createRenderUiTool({ resolveAgentCwd: async () => dir });

    const okResult = await tool.execute(
      { answer: "Here is your card.", spec: 'rows = Load("rows.json")\nCard("Summary", [Text("Loaded"), Table(["k", "v"], rows)])' },
      { agent: { session: { id: "sess_tool_1" } } },
    );
    expect(okResult.shown).toBe(true);

    await expect(
      tool.execute(
        { answer: "Buttons only", spec: 'Card("Pick", [Button("A"), Button("B")])' },
        { agent: { session: { id: "sess_tool_1" } } },
      ),
    ).rejects.toThrow(/only buttons/i);

    await expect(
      tool.execute(
        { answer: "Broken", spec: 'UnknownWidget("x")' },
        { agent: { session: { id: "sess_tool_1" } } },
      ),
    ).rejects.toThrow(/Nothing was shown/i);
  });

  it("registers DSH services, commands, and auto-repair through apply()", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-genui-apply-"));
    cleanupDirs.push(dir);

    const registeredEnv: any[] = [];
    const registeredPrompts: any[] = [];
    const registeredTools: any[] = [];
    const registeredCommands = new Map<string, any>();
    const registeredRoutes: any[] = [];
    const listeners = new Map<string, ((...args: any[]) => any)[]>();
    const followups: any[] = [];

    const mockAgent = {
      session: { id: "sess_apply_1" },
      followup: async (msg: unknown) => {
        followups.push(msg);
      },
    };

    const mockCtx: any = {
      connection: { admit: () => ({ peer: { principal: { kind: "owner" } } }) },
      shellEnv: { register: (entry: any) => { registeredEnv.push(entry); } },
      systemPrompt: { section: (sec: any) => { registeredPrompts.push(sec); } },
      tools: { register: (def: any, opts: any) => { registeredTools.push({ def, opts }); } },
      sessions: {},
      agents: { get: (id: string) => (id === "sess_apply_1" ? mockAgent : undefined) },
      commands: { register: (cmd: any) => { registeredCommands.set(cmd.name, cmd); } },
      webServer: { register: (route: any) => { registeredRoutes.push(route); } },
      get: (name: string) => mockCtx[name],
      on: (event: string, fn: (...args: any[]) => any) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      inject: (_deps: string[], cb: (scope: any) => any) => {
        cb(mockCtx);
      },
    };

    const prevHome = process.env.DSH_HOME;
    process.env.DSH_HOME = dir;
    try {
      apply(mockCtx, { autoInstructions: true, autoRepair: true, webLookups: false, extraFolders: "" });

      expect(registeredEnv).toHaveLength(1);
      const resolvedEnv = registeredEnv[0].resolve({ agent: { session: { id: "sess_apply_1" } } });
      expect(resolvedEnv.DSH_THREAD_STORAGE).toContain("sess_apply_1");
      cleanupDirs.push(resolvedEnv.DSH_THREAD_STORAGE);

      expect(registeredPrompts).toHaveLength(1);
      expect(registeredPrompts[0].interpolate).toBe(false);
      expect(registeredPrompts[0].text()).toContain("Inline UI reference");

      expect(registeredTools[0].def.name).toBe("render_ui");
      const preExec = listeners.get("tools/pre-execute")?.[0];
      expect(preExec).toBeTypeOf("function");
      expect(await preExec!({ name: "render_ui" }, async () => ({ kind: "ask" }))).toEqual({ kind: "allow" });
      expect(await preExec!({ name: "bash" }, async () => ({ kind: "ask" }))).toEqual({ kind: "ask" });

      expect(registeredRoutes.map((r) => r.path)).toContain("/genui/api");

      const demoCmd = registeredCommands.get("genui-demo");
      const demoRes = await demoCmd.handler({ rawInput: "Card", agent: mockAgent });
      expect(demoRes.kind).toBe("success");
      const parsedDemo = JSON.parse(demoRes.text);
      expect(parsedDemo.__genuiDemo).toBe(true);
      expect(parsedDemo.code).toContain("Card(");

      // Test turn/end auto-repair
      const onSessionEvent = listeners.get("session/event")?.[0];
      const fakeSession = {
        id: "sess_apply_1",
        header: {},
        snapshotEvents: () => [
          { type: "user/message", data: { message: { content: [{ type: "text", text: "draw something" }] } } },
          {
            type: "assistant/message",
            data: { message: { id: "m1", content: [{ type: "text", text: "```ui\nBogusCard(\"oops\")\n```" }] } },
          },
        ],
      };
      await onSessionEvent!(fakeSession, { type: "turn/end", data: { reason: { kind: "completed" } } });
      expect(followups).toHaveLength(1);
      expect(followups[0].content[0].text.startsWith(REPAIR_MARKER)).toBe(true);

      // Re-firing same turn/end does not duplicate followup
      await onSessionEvent!(fakeSession, { type: "turn/end", data: { reason: { kind: "completed" } } });
      expect(followups).toHaveLength(1);
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevHome;
    }
  });
});

describe("dsh client helpers", () => {
  it("formats dsh-resource file addresses accurately", () => {
    expect(fileAddressFor("s1", "/repo/proj", "src/app.ts")).toBe(
      "dsh-resource://file/session/s1/src/app.ts",
    );
    expect(fileAddressFor("s1", "/repo/proj", "/repo/proj/src/app.ts")).toBe(
      "dsh-resource://file/session/s1/src/app.ts",
    );
    expect(fileAddressFor("s1", "/repo/proj", "/tmp/out.txt")).toBe(
      "dsh-resource://file/session/s1//tmp/out.txt",
    );
  });
});
