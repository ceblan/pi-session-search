/**
 * The recent-sessions primer is appended to the system prompt, so it must be
 * byte-identical on every turn of one pi session: any drift invalidates the
 * provider prompt cache and re-bills the whole conversation each turn.
 */
import "./primer-home";

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import extension from "../index";

const HOME = process.env.HOME!;
const CWD = join(HOME, "work", "app");
const SESSION_DIR = join(HOME, ".pi", "agent", "sessions", "--work-app--");
const BASE_PROMPT = "You are a helpful agent.";
const T0 = Date.parse("2026-01-15T10:00:00.000Z");

type Handler = (event: any, ctx: any) => Promise<any>;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Load the extension exactly as pi would, capturing its registrations. */
function loadExtension() {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, any>();
  const tools = new Map<string, any>();

  extension({
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    registerCommand: (name: string, definition: any) => commands.set(name, definition),
    registerTool: (definition: any) => tools.set(definition.name, definition),
  } as any);

  const ctx = {
    cwd: CWD,
    ui: { notify: () => {}, setStatus: () => {} },
  };

  return {
    commands,
    tools,
    /** Fire session_start and wait for it to hand control back to pi. */
    async start() {
      await handlers.get("session_start")!({ reason: "startup" }, ctx);
    },
    /** One agent turn: returns the system prompt pi would send. */
    async prompt(text: string): Promise<string | undefined> {
      const result = await handlers.get("before_agent_start")!(
        { systemPrompt: BASE_PROMPT, prompt: text },
        ctx,
      );
      return result?.systemPrompt;
    },
    async shutdown() {
      await handlers.get("session_shutdown")!({}, ctx);
    },
  };
}

/** Poll turns until the index is ready and a primer is injected. */
async function waitForPrimer(harness: ReturnType<typeof loadExtension>): Promise<string> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const systemPrompt = await harness.prompt("first turn");
    if (systemPrompt) return systemPrompt;
    await delay(5);
  }
  assert.fail("recent-sessions primer never appeared");
}

/** Wipe the scratch HOME's sessions and index so each test starts empty. */
function resetFixture(): void {
  rmSync(join(HOME, ".pi"), { recursive: true, force: true });
  mkdirSync(SESSION_DIR, { recursive: true });
}

function writeSession(id: string, startedAt: string, firstMessage: string): void {
  mkdirSync(SESSION_DIR, { recursive: true });
  const lines = [
    { type: "session", version: 1, id, timestamp: startedAt, cwd: CWD },
    {
      type: "message",
      timestamp: startedAt,
      message: { role: "user", content: [{ type: "text", text: firstMessage }] },
    },
    {
      type: "message",
      timestamp: startedAt,
      message: {
        role: "assistant",
        provider: "zai",
        model: "glm-5.4",
        content: [{ type: "text", text: "ok" }],
      },
    },
  ];
  writeFileSync(
    join(SESSION_DIR, `${id}.jsonl`),
    lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
  );
}

describe("recent-sessions primer", () => {
  after(() => {
    rmSync(HOME, { recursive: true, force: true });
  });

  // @lat: [[lat#Primer de sesiones recientes]]
  it("keeps the system prompt byte-identical across turns", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    resetFixture();
    writeSession("turn-a", "2026-01-15T09:57:00.000Z", "started three minutes ago");
    writeSession("turn-b", "2026-01-15T09:00:00.000Z", "started an hour ago");

    const harness = loadExtension();
    await harness.start();

    const first = await waitForPrimer(harness);
    assert.match(first, /## Recent Sessions/);
    assert.ok(first.startsWith(BASE_PROMPT));

    t.mock.timers.setTime(T0 + 10 * 60_000);
    const later = await harness.prompt("a later turn with a different prompt");

    assert.equal(later, first);
    await harness.shutdown();
  });

  it("stays frozen when the index picks up a new session mid-session", async () => {
    resetFixture();
    writeSession("freeze-a", "2026-01-15T09:57:00.000Z", "already indexed at start");

    const harness = loadExtension();
    await harness.start();
    const frozen = await waitForPrimer(harness);

    writeSession("freeze-b", "2026-01-15T09:30:00.000Z", "indexed mid-session");
    await harness.commands.get("session-sync")!.handler("", {
      cwd: CWD,
      ui: { notify: () => {}, setStatus: () => {} },
    });

    const listed = await harness.tools.get("session_list")!.execute("call-1", {});
    assert.match(listed.content[0].text, /^2 sessions \(2 total indexed\)/);

    const later = await harness.prompt("a later turn");
    assert.equal(later, frozen);
    await harness.shutdown();
  });

  it("recomputes the primer on the next session_start", async () => {
    resetFixture();
    writeSession("renew-a", "2026-01-15T09:57:00.000Z", "before the new session");

    const harness = loadExtension();
    await harness.start();
    const first = await waitForPrimer(harness);
    await harness.shutdown();

    writeSession("renew-b", "2026-01-15T09:30:00.000Z", "after the new session");
    await harness.start();
    const second = await waitForPrimer(harness);

    assert.notEqual(second, first);
    assert.match(second, /after the new session/);
    await harness.shutdown();
  });
});
