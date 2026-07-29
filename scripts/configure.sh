#!/usr/bin/env bash

set -uo pipefail

log() {
  printf 'ai-editor: %s\n' "$*"
}

warn() {
  printf 'ai-editor: warning: %s\n' "$*" >&2
}

fail() {
  printf 'ai-editor: error: %s\n' "$*" >&2
  exit 1
}

resolve_ai_editor_home() {
  if [[ -n "${AI_EDITOR_HOME:-}" ]]; then
    printf '%s\n' "${AI_EDITOR_HOME}"
  elif [[ -n "${XDG_DATA_HOME:-}" ]]; then
    printf '%s/ai-editor\n' "${XDG_DATA_HOME}"
  else
    [[ -n "${HOME:-}" ]] ||
      fail "HOME is not set; set AI_EDITOR_HOME explicitly"
    printf '%s/.local/share/ai-editor\n' "${HOME}"
  fi
}

has_json_mcp_server() {
  local config_file="$1"

  node -e '
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.exit(
      Object.prototype.hasOwnProperty.call(
        config.mcpServers ?? {},
        "ai-editor",
      )
        ? 0
        : 1,
    );
  ' "${config_file}" >/dev/null 2>&1
}

is_valid_json() {
  local config_file="$1"

  node -e '
    const fs = require("node:fs");
    JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  ' "${config_file}" >/dev/null 2>&1
}

add_json_mcp_server() {
  local config_file="$1"

  node -e '
    const fs = require("node:fs");
    const path = require("node:path");

    const configFile = process.argv[1];
    const command = process.argv[2];
    const config = fs.existsSync(configFile)
      ? JSON.parse(fs.readFileSync(configFile, "utf8"))
      : {};
    const mode = fs.existsSync(configFile)
      ? fs.statSync(configFile).mode
      : 0o600;
    const temporaryFile = `${configFile}.tmp-${process.pid}`;

    if (
      config.mcpServers !== undefined &&
      (config.mcpServers === null ||
        typeof config.mcpServers !== "object" ||
        Array.isArray(config.mcpServers))
    ) {
      throw new Error(`${configFile} contains an invalid mcpServers value`);
    }

    config.mcpServers ??= {};
    config.mcpServers["ai-editor"] = { command };

    fs.mkdirSync(path.dirname(configFile), { recursive: true });

    try {
      fs.writeFileSync(
        temporaryFile,
        `${JSON.stringify(config, null, 2)}\n`,
        { mode },
      );
      fs.renameSync(temporaryFile, configFile);
    } finally {
      fs.rmSync(temporaryFile, { force: true });
    }
  ' "${config_file}" "${MCP_COMMAND}"
}

DETECTED_CLIENTS=0
CONFIGURED_CLIENTS=0
FAILED_CLIENTS=0

configure_codex() {
  local config_dir="${HOME}/.codex"
  local config_file="${config_dir}/config.toml"

  if [[ ! -d "${config_dir}" && ! -f "${config_file}" ]]; then
    return
  fi

  ((DETECTED_CLIENTS += 1))

  if ! command -v codex >/dev/null 2>&1; then
    warn "Codex configuration found, but the codex command is unavailable"
    ((FAILED_CLIENTS += 1))
    return
  fi

  if codex mcp get ai-editor --json >/dev/null 2>&1; then
    log "Codex already has an ai-editor MCP server"
    ((CONFIGURED_CLIENTS += 1))
    return
  fi

  if codex mcp add ai-editor -- "${MCP_COMMAND}"; then
    log "configured Codex"
    ((CONFIGURED_CLIENTS += 1))
  else
    warn "could not configure Codex"
    ((FAILED_CLIENTS += 1))
  fi
}

configure_cursor() {
  local config_dir="${HOME}/.cursor"
  local config_file="${config_dir}/mcp.json"

  if [[ ! -d "${config_dir}" && ! -f "${config_file}" ]]; then
    return
  fi

  ((DETECTED_CLIENTS += 1))

  if [[ -f "${config_file}" ]]; then
    if ! is_valid_json "${config_file}"; then
      warn "Cursor MCP configuration is not valid JSON: ${config_file}"
      ((FAILED_CLIENTS += 1))
      return
    fi

    if has_json_mcp_server "${config_file}"; then
      log "Cursor already has an ai-editor MCP server"
      ((CONFIGURED_CLIENTS += 1))
      return
    fi
  fi

  if add_json_mcp_server "${config_file}"; then
    log "configured Cursor"
    ((CONFIGURED_CLIENTS += 1))
  else
    warn "could not configure Cursor"
    ((FAILED_CLIENTS += 1))
  fi
}

configure_claude() {
  local config_dir="${HOME}/.claude"
  local config_file="${HOME}/.claude.json"

  if [[ ! -d "${config_dir}" && ! -f "${config_file}" ]]; then
    return
  fi

  ((DETECTED_CLIENTS += 1))

  if [[ -f "${config_file}" ]]; then
    if ! is_valid_json "${config_file}"; then
      warn "Claude configuration is not valid JSON: ${config_file}"
      ((FAILED_CLIENTS += 1))
      return
    fi

    if has_json_mcp_server "${config_file}"; then
      log "Claude already has an ai-editor MCP server"
      ((CONFIGURED_CLIENTS += 1))
      return
    fi
  fi

  if ! command -v claude >/dev/null 2>&1; then
    warn "Claude configuration found, but the claude command is unavailable"
    ((FAILED_CLIENTS += 1))
    return
  fi

  if claude mcp add \
    --transport stdio \
    --scope user \
    ai-editor \
    -- \
    "${MCP_COMMAND}"; then
    log "configured Claude"
    ((CONFIGURED_CLIENTS += 1))
  else
    warn "could not configure Claude"
    ((FAILED_CLIENTS += 1))
  fi
}

[[ -n "${HOME:-}" ]] || fail "HOME is not set"
command -v node >/dev/null 2>&1 ||
  fail "required command not found: node"

AI_EDITOR_INSTALL_HOME="$(resolve_ai_editor_home)"
MCP_COMMAND="${AI_EDITOR_INSTALL_HOME}/bin/ai-editor-mcp"

[[ -x "${MCP_COMMAND}" ]] ||
  fail "installed MCP command not found: ${MCP_COMMAND}; run scripts/install.sh first"

configure_codex
configure_cursor
configure_claude

((DETECTED_CLIENTS > 0)) ||
  fail "no Codex, Cursor, or Claude configuration was found"

if ((FAILED_CLIENTS > 0)); then
  fail "configured ${CONFIGURED_CLIENTS} of ${DETECTED_CLIENTS} detected clients"
fi

log "configured ${CONFIGURED_CLIENTS} detected clients"
