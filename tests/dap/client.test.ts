import type { DebugProtocol } from "@vscode/debugprotocol";
import { afterEach, describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DapClient } from "../../src/dap/client.js";

const adapterPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/fake-dap-adapter.mjs",
);

const clients: DapClient[] = [];

function startFakeAdapter(mode: string, requestTimeoutMs = 200): DapClient {
  const client = DapClient.spawn({
    command: process.execPath,
    args: [adapterPath, mode],
    requestTimeoutMs,
  });
  clients.push(client);
  return client;
}

function waitForEvent(
  client: DapClient,
  eventName: string,
): Promise<DebugProtocol.Event> {
  return new Promise((resolve) => {
    const unsubscribe = client.onEvent((event) => {
      if (event.event === eventName) {
        unsubscribe();
        resolve(event);
      }
    });
  });
}

function waitForExit(client: DapClient) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      const unsubscribe = client.onExit((exit) => {
        unsubscribe();
        resolve(exit);
      });
    },
  );
}

afterEach(async () => {
  const pending = clients.splice(0).map((client) => client.dispose());
  await Promise.allSettled(pending);
});

describe("DapClient", () => {
  test("sends initialize requests and captures adapter events", async () => {
    const client = startFakeAdapter("basic");
    const initialized = waitForEvent(client, "initialized");

    const response = await client.sendRequest<
      DebugProtocol.InitializeRequestArguments,
      DebugProtocol.Capabilities
    >("initialize", {
      adapterID: "fake",
      clientID: "ai-editor",
    });

    expect(response).toMatchObject({
      type: "response",
      success: true,
      command: "initialize",
      body: { supportsConfigurationDoneRequest: true },
    });
    await expect(initialized).resolves.toMatchObject({
      type: "event",
      event: "initialized",
    });
  });

  test("correlates out-of-order responses to their original requests", async () => {
    const client = startFakeAdapter("basic");

    const slow = client.sendRequest("slow");
    const fast = client.sendRequest("fast");

    await expect(fast).resolves.toMatchObject({
      command: "fast",
      body: { label: "fast" },
    });
    await expect(slow).resolves.toMatchObject({
      command: "slow",
      body: { label: "slow" },
    });
  });

  test("rejects a request when the adapter does not respond before timeout", async () => {
    const client = startFakeAdapter("silent", 25);

    await expect(client.sendRequest("initialize")).rejects.toMatchObject({
      name: "DapRequestTimeoutError",
      command: "initialize",
    });
  });

  test("rejects pending requests and emits exit details when the adapter exits", async () => {
    const client = startFakeAdapter("exit-on-request");
    const exit = waitForExit(client);

    await expect(client.sendRequest("initialize")).rejects.toMatchObject({
      name: "DapAdapterExitedError",
    });
    await expect(exit).resolves.toEqual({ code: 42, signal: null });
  });
});
