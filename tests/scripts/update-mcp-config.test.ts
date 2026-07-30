import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const updater = join(process.cwd(), "scripts", "update-mcp-config.mjs");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("JSON MCP configuration updates", () => {
  test("updates the command while preserving environment and unrelated settings", async () => {
    const configFile = await createConfigFile(
      "mcp.json",
      JSON.stringify(
        {
          theme: "dark",
          mcpServers: {
            "ai-editor": {
              command: "/old/ai-editor-mcp",
              args: ["--existing"],
              env: {
                EXISTING: "custom",
              },
              disabledTools: ["evaluate_expression"],
            },
            other: {
              command: "/other/server",
            },
          },
        },
        null,
        2,
      ),
    );

    await expect(
      runUpdater("json", configFile, "/new/ai-editor-mcp"),
    ).resolves.toBe("updated");

    const config = JSON.parse(await readFile(configFile, "utf8"));
    expect(config).toEqual({
      theme: "dark",
      mcpServers: {
        "ai-editor": {
          command: "/new/ai-editor-mcp",
          args: ["--existing"],
          env: {
            EXISTING: "custom",
          },
          disabledTools: ["evaluate_expression"],
        },
        other: {
          command: "/other/server",
        },
      },
    });
  });

  test("does not rewrite an entry whose command is current", async () => {
    const original =
      '{"mcpServers":{"ai-editor":{"command":"/current","env":{"KEEP":"yes"}}}}';
    const configFile = await createConfigFile("mcp.json", original);

    await expect(
      runUpdater("json", configFile, "/current"),
    ).resolves.toBe("unchanged");
    await expect(readFile(configFile, "utf8")).resolves.toBe(original);
  });

  test("adds the ai-editor entry without changing other servers", async () => {
    const configFile = await createConfigFile(
      "mcp.json",
      '{"mcpServers":{"other":{"command":"/other"}}}',
    );

    await expect(
      runUpdater("json", configFile, "/new/ai-editor-mcp"),
    ).resolves.toBe("added");

    const config = JSON.parse(await readFile(configFile, "utf8"));
    expect(config.mcpServers).toEqual({
      other: {
        command: "/other",
      },
      "ai-editor": {
        command: "/new/ai-editor-mcp",
      },
    });
  });

  test("rejects an invalid existing entry without modifying the file", async () => {
    const original = '{"mcpServers":{"ai-editor":"invalid"}}';
    const configFile = await createConfigFile("mcp.json", original);

    await expect(
      runUpdater("json", configFile, "/new/ai-editor-mcp"),
    ).rejects.toThrow("Command failed");
    await expect(readFile(configFile, "utf8")).resolves.toBe(original);
  });
});

describe("Codex MCP configuration updates", () => {
  test("updates only the command in the ai-editor table", async () => {
    const configFile = await createConfigFile(
      "config.toml",
      `model = "gpt-5"

[mcp_servers.ai-editor]
command = "/old/ai-editor-mcp"
args = ["--existing"]
enabled_tools = ["inspect_paused_state"]

[mcp_servers.ai-editor.env]
AI_EDITOR_JAVA_EXECUTABLE = "/custom/java"

[mcp_servers.other]
command = "/other/server"
`,
    );

    await expect(
      runUpdater("codex-toml", configFile, "/new/ai-editor-mcp"),
    ).resolves.toBe("updated");

    await expect(readFile(configFile, "utf8")).resolves.toBe(
      `model = "gpt-5"

[mcp_servers.ai-editor]
command = "/new/ai-editor-mcp"
args = ["--existing"]
enabled_tools = ["inspect_paused_state"]

[mcp_servers.ai-editor.env]
AI_EDITOR_JAVA_EXECUTABLE = "/custom/java"

[mcp_servers.other]
command = "/other/server"
`,
    );
  });

  test("does not rewrite an up-to-date quoted table", async () => {
    const original = `[mcp_servers."ai-editor"]
command = "/current"
`;
    const configFile = await createConfigFile("config.toml", original);

    await expect(
      runUpdater("codex-toml", configFile, "/current"),
    ).resolves.toBe("unchanged");
    await expect(readFile(configFile, "utf8")).resolves.toBe(original);
  });

  test("rejects an unexpected table without modifying the file", async () => {
    const original = `[mcp_servers.ai-editor]
args = []
`;
    const configFile = await createConfigFile("config.toml", original);

    await expect(
      runUpdater("codex-toml", configFile, "/new/ai-editor-mcp"),
    ).rejects.toThrow("Command failed");
    await expect(readFile(configFile, "utf8")).resolves.toBe(original);
  });
});

async function runUpdater(
  format: "json" | "codex-toml",
  configFile: string,
  command: string,
): Promise<string> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [updater, format, configFile, command],
    {
      encoding: "utf8",
    },
  );
  return stdout;
}

async function createConfigFile(
  name: string,
  content: string,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ai-editor-mcp-config-"));
  temporaryDirectories.push(directory);
  const configFile = join(directory, name);
  await writeFile(configFile, content);
  return configFile;
}
