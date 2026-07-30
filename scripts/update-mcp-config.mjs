#!/usr/bin/env node

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const [, , format, configFile, command] = process.argv;

if (
  !["json", "codex-toml"].includes(format) ||
  !configFile ||
  !command
) {
  process.stderr.write(
    "Usage: update-mcp-config.mjs <json|codex-toml> <config-file> <command>\n",
  );
  process.exit(2);
}

try {
  const result =
    format === "json"
      ? updateJsonConfig(configFile, command)
      : updateCodexToml(configFile, command);
  process.stdout.write(result);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`ai-editor config updater: ${message}\n`);
  process.exit(1);
}

function updateJsonConfig(file, desiredCommand) {
  const exists = existsSync(file);
  const config = exists ? JSON.parse(readFileSync(file, "utf8")) : {};

  if (!isObject(config)) {
    throw new Error(`${file} must contain a JSON object`);
  }
  if (config.mcpServers !== undefined && !isObject(config.mcpServers)) {
    throw new Error(`${file} contains an invalid mcpServers value`);
  }

  const mcpServers = config.mcpServers ?? {};
  const existing = mcpServers["ai-editor"];
  if (existing !== undefined && !isObject(existing)) {
    throw new Error(`${file} contains an invalid ai-editor MCP server`);
  }
  if (existing?.command === desiredCommand) {
    return "unchanged";
  }

  config.mcpServers = mcpServers;
  mcpServers["ai-editor"] = {
    ...(existing ?? {}),
    command: desiredCommand,
  };

  writeAtomic(
    file,
    `${JSON.stringify(config, null, 2)}\n`,
    exists ? statSync(file).mode : 0o600,
  );
  return existing === undefined ? "added" : "updated";
}

function updateCodexToml(file, desiredCommand) {
  if (!existsSync(file)) {
    throw new Error(`Codex configuration does not exist: ${file}`);
  }

  const content = readFileSync(file, "utf8");
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/u);
  const tablePattern =
    /^\s*\[\s*mcp_servers\s*\.\s*(?:"ai-editor"|'ai-editor'|ai-editor)\s*\]\s*(?:#.*)?$/u;
  const tableIndexes = lines
    .map((line, index) => (tablePattern.test(line) ? index : -1))
    .filter((index) => index >= 0);

  if (tableIndexes.length !== 1) {
    throw new Error(
      `expected exactly one [mcp_servers.ai-editor] table in ${file}`,
    );
  }

  const tableIndex = tableIndexes[0];
  const tableEnd = lines.findIndex(
    (line, index) => index > tableIndex && /^\s*\[/u.test(line),
  );
  const endIndex = tableEnd < 0 ? lines.length : tableEnd;
  const commandPattern =
    /^(\s*)command\s*=\s*("(?:\\.|[^"\\])*"|'[^']*')\s*(#.*)?$/u;
  const commandIndexes = lines
    .map((line, index) =>
      index > tableIndex && index < endIndex && commandPattern.test(line)
        ? index
        : -1,
    )
    .filter((index) => index >= 0);

  if (commandIndexes.length !== 1) {
    throw new Error(
      `expected exactly one command in the ai-editor table in ${file}`,
    );
  }

  const commandIndex = commandIndexes[0];
  const match = commandPattern.exec(lines[commandIndex]);
  if (!match?.[2]) {
    throw new Error(`could not read the ai-editor command in ${file}`);
  }

  const currentCommand = readTomlString(match[2]);
  if (currentCommand === desiredCommand) {
    return "unchanged";
  }

  const comment = match[3] ? ` ${match[3]}` : "";
  lines[commandIndex] =
    `${match[1] ?? ""}command = ${JSON.stringify(desiredCommand)}${comment}`;
  writeAtomic(file, lines.join(newline), statSync(file).mode);
  return "updated";
}

function readTomlString(value) {
  if (value.startsWith("'")) {
    return value.slice(1, -1);
  }
  return JSON.parse(value);
}

function writeAtomic(file, content, mode) {
  const temporaryFile = `${file}.tmp-${process.pid}`;
  mkdirSync(dirname(file), { recursive: true });

  try {
    writeFileSync(temporaryFile, content, { mode });
    renameSync(temporaryFile, file);
  } finally {
    rmSync(temporaryFile, { force: true });
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
