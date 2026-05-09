import type { DebugProtocol } from "@vscode/debugprotocol";
import { afterEach, describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { createServer, type Server, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { encodeDapMessage } from "../../src/dap/protocol.js";
import { DapClient } from "../../src/dap/client.js";

const adapterPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/fake-dap-adapter.mjs",
);

const clients: DapClient[] = [];
const servers: Server[] = [];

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
  await Promise.allSettled(servers.splice(0).map((server) => closeServer(server)));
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

  test("connects to a TCP DAP server", async () => {
    const server = createServer((socket: Socket) => {
      socket.on("data", () => {
        const response: DebugProtocol.Response = {
          seq: 1,
          type: "response",
          request_seq: 1,
          success: true,
          command: "initialize",
          body: { supportsConfigurationDoneRequest: true },
        };
        socket.write(encodeDapMessage(response));
      });
    });
    servers.push(server);

    const port = await listenOnRandomPort(server);
    const client = await DapClient.connectTcp({
      host: "127.0.0.1",
      port,
      requestTimeoutMs: 200,
    });
    clients.push(client);

    await expect(client.sendRequest("initialize")).resolves.toMatchObject({
      command: "initialize",
      body: { supportsConfigurationDoneRequest: true },
    });
  });
});

function listenOnRandomPort(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address) {
        resolve(address.port);
        return;
      }

      reject(new Error("TCP test server did not expose a port"));
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
