# ai-editor

ai-editor is a local MCP server that gives AI clients structured access to Java debugging through JDT LS, Microsoft Java Debug, and DAP.

## Install

The installer supports macOS and Linux. It requires Node.js 22.12 or newer, JDK 21 or newer, Python 3.9 or newer, `npm`, `curl`, `tar`, and `unzip`.

The installer resolves and pins the actual JDK 21+ executable for JDT LS. A
debugged application uses Java from the MCP server's `PATH` by default. Set
`javaVersion` in its launch configuration to request another installed runtime:

```json
{
  "javaVersion": 14
}
```

On macOS, version selection checks `PATH`, `java_home`, then SDKMAN. On Linux,
it checks `PATH` and SDKMAN. An exact SDKMAN identifier such as
`"14.0.2-tem"` can be used when more than one runtime matches.

From the repository root, run:

```bash
./scripts/install.sh
```

To also add the MCP server to detected Codex, Cursor, and Claude
configurations, run:

```bash
./scripts/install.sh --configure
```

To update ai-editor, update this repository and rerun `./scripts/install.sh`.
Restart the MCP server or AI client afterward. Run
`./scripts/install.sh --configure` instead only when the release notes say that
the client MCP configuration changed.

The `ai-editor` MCP entry is updated non-destructively. Managed fields such as
the command, arguments, or transport may be changed when required. Existing
environment values and unrelated client settings are preserved; newly required
environment keys may be added without overwriting existing values. Every
release that requires installation or client-configuration changes must state
which installer command users should rerun.

The server and its Java debugging infrastructure are installed under:

```text
${XDG_DATA_HOME:-$HOME/.local/share}/ai-editor
```

Set `AI_EDITOR_HOME` to use another absolute installation path:

```bash
AI_EDITOR_HOME=/absolute/path/to/ai-editor ./scripts/install.sh
```

## Configure

Run:

```bash
./scripts/configure.sh
```

The script detects existing Codex, Cursor, and Claude configuration, then adds
the installed `ai-editor` MCP server to each detected client. It leaves an
existing `ai-editor` entry unchanged.

If ai-editor was installed under a custom path, provide the same path when
configuring the clients:

```bash
AI_EDITOR_HOME=/absolute/path/to/ai-editor ./scripts/configure.sh
```
