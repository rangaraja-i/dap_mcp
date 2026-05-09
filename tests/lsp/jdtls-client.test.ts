import { afterEach, describe, expect, test } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JdtlsClient } from "../../src/lsp/jdtls-client.js";

const fakeJdtlsPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/fake-jdtls-server.mjs",
);

const clients: JdtlsClient[] = [];

afterEach(async () => {
  await Promise.allSettled(clients.splice(0).map((client) => client.dispose()));
});

describe("JdtlsClient", () => {
  test("starts a Java debug server through jdtls", async () => {
    const client = JdtlsClient.spawn({
      command: process.execPath,
      args: [fakeJdtlsPath],
      cwd: process.cwd(),
      javaDebugBundlePath: "/debug-bundles/com.microsoft.java.debug.plugin.jar",
      javaExecutable: "/jdks/java-21/bin/java",
      env: {
        EXPECTED_JAVA_DEBUG_BUNDLE:
          "/debug-bundles/com.microsoft.java.debug.plugin.jar",
        EXPECTED_JAVA_EXECUTABLE: "/jdks/java-21/bin/java",
        EXPECTED_MAIN_CLASS: "com.example.Application",
        EXPECTED_PROJECT_NAME: "demo-api",
        DEBUG_SERVER_PORT: "4711",
      },
      requestTimeoutMs: 200,
    });
    clients.push(client);

    await client.initialize();

    await expect(
      client.resolveClasspath({
        mainClass: "com.example.Application",
        projectName: "demo-api",
      }),
    ).resolves.toEqual({
      modulePaths: ["/workspace/app/target/modules"],
      classPaths: ["/workspace/app/target/classes", "/workspace/app/dependency.jar"],
    });
    await expect(client.startDebugSession()).resolves.toBe(4711);
  });

  test("includes jdtls stderr when startup fails", async () => {
    const client = JdtlsClient.spawn({
      command: process.execPath,
      args: [fakeJdtlsPath, "exit-with-stderr"],
      cwd: process.cwd(),
      javaDebugBundlePath: "/debug-bundles/com.microsoft.java.debug.plugin.jar",
      requestTimeoutMs: 200,
    });
    clients.push(client);

    await expect(client.initialize()).rejects.toThrow(
      "Exception: jdtls requires at least Java 21",
    );
  });

  test("forces jdtls disposal when the process is slow to exit", async () => {
    const client = JdtlsClient.spawn({
      command: process.execPath,
      args: [fakeJdtlsPath, "slow-exit-on-sigterm"],
      cwd: process.cwd(),
      javaDebugBundlePath: "/debug-bundles/com.microsoft.java.debug.plugin.jar",
      env: {
        EXPECTED_JAVA_DEBUG_BUNDLE:
          "/debug-bundles/com.microsoft.java.debug.plugin.jar",
      },
      requestTimeoutMs: 200,
      disposeTimeoutMs: 25,
    });

    await client.initialize();

    await expect(
      Promise.race([
        client.dispose().then(() => "disposed"),
        delay(100).then(() => "timed-out"),
      ]),
    ).resolves.toBe("disposed");
  });
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
