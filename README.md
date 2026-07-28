# ai-editor

ai-editor is a local MCP server that gives AI clients structured access to Java debugging through JDT LS, Microsoft Java Debug, and DAP.

## Install

The installer supports macOS and Linux. It requires Node.js 22.12 or newer, JDK 21 or newer, Python 3.9 or newer, `npm`, `curl`, `tar`, and `unzip`.

From the repository root, run:

```bash
./scripts/install.sh
```

To also add the MCP server to detected Codex, Cursor, and Claude
configurations, run:

```bash
./scripts/install.sh --configure
```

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
