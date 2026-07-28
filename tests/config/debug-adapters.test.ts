import { describe, expect, test } from "vitest";
import {
  readManagedJavaDebugAdapterConfig,
} from "../../src/config/debug-adapters.js";

describe("managed Java debug adapter config", () => {
  test("uses the global ai-editor installation by default", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        HOME: "/home/test-user",
      }),
    ).toEqual({
      jdtlsCommand:
        "/home/test-user/.local/share/ai-editor/debuggers/java/jdtls/bin/jdtls",
      javaExecutable: "java",
      javaDebugBundlePath:
        "/home/test-user/.local/share/ai-editor/debuggers/java/java-debug/java-debug.jar",
      debugServerHost: "127.0.0.1",
    });
  });

  test("uses XDG_DATA_HOME when it is configured", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        HOME: "/home/test-user",
        XDG_DATA_HOME: "/data",
      }),
    ).toMatchObject({
      jdtlsCommand: "/data/ai-editor/debuggers/java/jdtls/bin/jdtls",
      javaDebugBundlePath:
        "/data/ai-editor/debuggers/java/java-debug/java-debug.jar",
    });
  });

  test("allows overriding the global ai-editor installation", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        AI_EDITOR_HOME: "/opt/ai-editor",
      }),
    ).toMatchObject({
      jdtlsCommand: "/opt/ai-editor/debuggers/java/jdtls/bin/jdtls",
      javaDebugBundlePath:
        "/opt/ai-editor/debuggers/java/java-debug/java-debug.jar",
    });
  });

  test("reads Java debug adapter paths from env", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        AI_EDITOR_JDTLS_COMMAND: "/opt/jdtls/bin/jdtls",
        AI_EDITOR_JAVA_EXECUTABLE: "/opt/jdk-21/bin/java",
        AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH: "/opt/java-debug/plugin.jar",
      }),
    ).toEqual({
      jdtlsCommand: "/opt/jdtls/bin/jdtls",
      javaExecutable: "/opt/jdk-21/bin/java",
      javaDebugBundlePath: "/opt/java-debug/plugin.jar",
      debugServerHost: "127.0.0.1",
    });
  });

  test("allows overriding the debug server host from env", () => {
    expect(
      readManagedJavaDebugAdapterConfig({
        AI_EDITOR_JDTLS_COMMAND: "/opt/jdtls/bin/jdtls",
        AI_EDITOR_JAVA_EXECUTABLE: "/opt/jdk-21/bin/java",
        AI_EDITOR_JAVA_DEBUG_BUNDLE_PATH: "/opt/java-debug/plugin.jar",
        AI_EDITOR_DEBUG_SERVER_HOST: "localhost",
      }),
    ).toMatchObject({
      debugServerHost: "localhost",
    });
  });
});
