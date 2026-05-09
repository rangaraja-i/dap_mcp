import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { startAiEditorMcpServer } from "./server.js";

async function main(): Promise<void> {
  const runtime = await startAiEditorMcpServer({
    transport: new StdioServerTransport(),
  });
  let shuttingDown = false;

  async function shutdown(exitCode?: number): Promise<void> {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    await runtime.close();
    if (exitCode !== undefined) {
      process.exit(exitCode);
    }
  }

  process.once("SIGINT", () => {
    void shutdown(0);
  });
  process.once("SIGTERM", () => {
    void shutdown(0);
  });
  process.stdin.once("end", () => {
    void shutdown();
  });
  process.stdin.once("close", () => {
    void shutdown();
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
