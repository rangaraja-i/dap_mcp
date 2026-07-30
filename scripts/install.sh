#!/usr/bin/env bash

set -euo pipefail

JDTLS_VERSION="1.60.0"
JDTLS_ARCHIVE="jdt-language-server-1.60.0-202606262232.tar.gz"
JDTLS_SHA256="e94c303d8198f977930803582738771fd18c52c5492878410bf222b1aa81ef1d"
JDTLS_URL="https://download.eclipse.org/jdtls/milestones/${JDTLS_VERSION}/${JDTLS_ARCHIVE}"

JAVA_DEBUG_VERSION="0.59.2026072407"
JAVA_DEBUG_SHA256="8e7a31a34e93fee88418e70bd88f58513676ad3d26f0e8215b31425cbc7a8ac6"
JAVA_DEBUG_URL="https://vscjava.gallery.vsassets.io/_apis/public/gallery/publisher/vscjava/extension/vscode-java-debug/${JAVA_DEBUG_VERSION}/assetbyname/Microsoft.VisualStudio.Services.VSIXPackage"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPOSITORY_ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"

log() {
  printf 'ai-editor: %s\n' "$*"
}

fail() {
  printf 'ai-editor: error: %s\n' "$*" >&2
  exit 1
}

usage() {
  printf '%s\n' \
    'Usage: ./scripts/install.sh [--configure]' \
    '' \
    'Options:' \
    '  --configure  Configure detected Codex, Cursor, and Claude clients after installation.' \
    '  -h, --help   Show this help message.'
}

CONFIGURE_CLIENTS=0

for argument in "$@"; do
  case "${argument}" in
    --configure) CONFIGURE_CLIENTS=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) fail "unknown argument: ${argument}; run ./scripts/install.sh --help for usage" ;;
  esac
done

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

resolve_ai_editor_home() {
  if [[ -n "${AI_EDITOR_HOME:-}" ]]; then
    printf '%s\n' "${AI_EDITOR_HOME}"
  elif [[ -n "${XDG_DATA_HOME:-}" ]]; then
    printf '%s/ai-editor\n' "${XDG_DATA_HOME}"
  else
    [[ -n "${HOME:-}" ]] || fail "HOME is not set; set AI_EDITOR_HOME explicitly"
    printf '%s/.local/share/ai-editor\n' "${HOME}"
  fi
}

read_java_major_version() {
  local version
  version="$("$1" -version 2>&1 | awk -F '"' '/version/ { print $2; exit }')"
  [[ -n "${version}" ]] || fail "could not determine the Java version from $1"

  if [[ "${version}" == 1.* ]]; then
    printf '%s\n' "${version#1.}" | cut -d '.' -f 1
  else
    printf '%s\n' "${version%%.*}"
  fi
}

resolve_java_executable() {
  local java_command="$1"
  local node_command="$2"
  local java_home
  local java_executable

  java_home="$(
    "${java_command}" -XshowSettings:properties -version 2>&1 |
      awk '/^[[:space:]]*java\.home[[:space:]]*=/ {
        sub(/^[^=]*=[[:space:]]*/, "")
        print
        exit
      }'
  )"
  [[ -n "${java_home}" ]] ||
    fail "could not determine java.home from ${java_command}"

  java_executable="${java_home}/bin/java"
  [[ -x "${java_executable}" ]] ||
    fail "resolved Java executable is not runnable: ${java_executable}"

  "${node_command}" -e '
    const { realpathSync } = require("node:fs");
    process.stdout.write(realpathSync(process.argv[1]));
  ' "${java_executable}"
}

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "${file}" | awk '{ print $1 }')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "${file}" | awk '{ print $1 }')"
  else
    fail "sha256sum or shasum is required"
  fi

  [[ "${actual}" == "${expected}" ]] ||
    fail "checksum verification failed for $(basename -- "${file}")"
}

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

case "$(uname -s)" in
  Darwin | Linux) ;;
  *) fail "only macOS and Linux are supported" ;;
esac

for command_name in node npm java python3 curl tar unzip awk sed; do
  require_command "${command_name}"
done

NODE_EXECUTABLE="$(command -v node)"
JAVA_COMMAND="$(command -v java)"
JAVA_MAJOR="$(read_java_major_version "${JAVA_COMMAND}")"

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1);
' || fail "Node.js 22.12 or newer is required"
((JAVA_MAJOR >= 21)) || fail "Java 21 or newer is required by JDT LS"
JAVA_EXECUTABLE="$(
  resolve_java_executable "${JAVA_COMMAND}" "${NODE_EXECUTABLE}"
)"
JAVA_MAJOR="$(read_java_major_version "${JAVA_EXECUTABLE}")"
((JAVA_MAJOR >= 21)) ||
  fail "resolved Java executable must be Java 21 or newer"
python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)' ||
  fail "Python 3.9 or newer is required by the JDT LS launcher"

AI_EDITOR_HOME="$(resolve_ai_editor_home)"
[[ "${AI_EDITOR_HOME}" == /* ]] ||
  fail "AI_EDITOR_HOME must be an absolute path"
[[ "${AI_EDITOR_HOME}" != "/" ]] ||
  fail "AI_EDITOR_HOME cannot be the filesystem root"
if [[ -n "${HOME:-}" && "${AI_EDITOR_HOME}" == "${HOME}" ]]; then
  fail "AI_EDITOR_HOME cannot be the user home directory"
fi

INSTALL_PARENT="$(dirname -- "${AI_EDITOR_HOME}")"
mkdir -p "${INSTALL_PARENT}"
WORK_DIR="$(mktemp -d "${INSTALL_PARENT}/.ai-editor-install.XXXXXX")"
STAGE_DIR="${WORK_DIR}/stage"
PREVIOUS_DIR="${WORK_DIR}/previous"
INSTALL_COMPLETE=0

cleanup() {
  local status=$?
  trap - EXIT INT TERM

  if ((status != 0 && INSTALL_COMPLETE == 0)) &&
    [[ -d "${PREVIOUS_DIR}" && ! -e "${AI_EDITOR_HOME}" ]]; then
    mv "${PREVIOUS_DIR}" "${AI_EDITOR_HOME}"
  fi

  rm -rf "${WORK_DIR}"
  exit "${status}"
}
trap cleanup EXIT INT TERM

mkdir -p \
  "${STAGE_DIR}/bin" \
  "${STAGE_DIR}/server" \
  "${STAGE_DIR}/debuggers/java/jdtls" \
  "${STAGE_DIR}/debuggers/java/java-debug"

log "building MCP server"
cp \
  "${REPOSITORY_ROOT}/package.json" \
  "${REPOSITORY_ROOT}/package-lock.json" \
  "${REPOSITORY_ROOT}/tsconfig.json" \
  "${REPOSITORY_ROOT}/tsconfig.runtime.json" \
  "${STAGE_DIR}/server/"
cp -R "${REPOSITORY_ROOT}/src" "${STAGE_DIR}/server/src"
(
  cd "${STAGE_DIR}/server"
  npm ci
  npm run compile
  npm prune --omit=dev
  rm -rf src tsconfig.json tsconfig.runtime.json
)

log "installing JDT LS ${JDTLS_VERSION}"
JDTLS_DOWNLOAD="${WORK_DIR}/${JDTLS_ARCHIVE}"
curl --fail --location --retry 3 --output "${JDTLS_DOWNLOAD}" "${JDTLS_URL}"
verify_sha256 "${JDTLS_DOWNLOAD}" "${JDTLS_SHA256}"
tar -xzf "${JDTLS_DOWNLOAD}" -C "${STAGE_DIR}/debuggers/java/jdtls"
[[ -f "${STAGE_DIR}/debuggers/java/jdtls/bin/jdtls" ]] ||
  fail "the JDT LS archive did not contain bin/jdtls"
chmod +x "${STAGE_DIR}/debuggers/java/jdtls/bin/jdtls"

log "installing Java Debug ${JAVA_DEBUG_VERSION}"
JAVA_DEBUG_DOWNLOAD="${WORK_DIR}/java-debug.vsix"
JAVA_DEBUG_EXTRACT="${WORK_DIR}/java-debug"
curl --fail --location --retry 3 --output "${JAVA_DEBUG_DOWNLOAD}" "${JAVA_DEBUG_URL}"
verify_sha256 "${JAVA_DEBUG_DOWNLOAD}" "${JAVA_DEBUG_SHA256}"
mkdir -p "${JAVA_DEBUG_EXTRACT}"
unzip -q "${JAVA_DEBUG_DOWNLOAD}" \
  "extension/server/com.microsoft.java.debug.plugin-*.jar" \
  "extension/LICENSE.txt" \
  "extension/ThirdPartyNotices.txt" \
  -d "${JAVA_DEBUG_EXTRACT}"

JAVA_DEBUG_JARS=(
  "${JAVA_DEBUG_EXTRACT}"/extension/server/com.microsoft.java.debug.plugin-*.jar
)
[[ ${#JAVA_DEBUG_JARS[@]} -eq 1 && -f "${JAVA_DEBUG_JARS[0]}" ]] ||
  fail "the Java Debug package did not contain exactly one debug plugin jar"
cp \
  "${JAVA_DEBUG_JARS[0]}" \
  "${STAGE_DIR}/debuggers/java/java-debug/java-debug.jar"
cp \
  "${JAVA_DEBUG_EXTRACT}/extension/LICENSE.txt" \
  "${JAVA_DEBUG_EXTRACT}/extension/ThirdPartyNotices.txt" \
  "${STAGE_DIR}/debuggers/java/java-debug/"

NODE_LITERAL="$(shell_quote "${NODE_EXECUTABLE}")"
JAVA_LITERAL="$(shell_quote "${JAVA_EXECUTABLE}")"
cat >"${STAGE_DIR}/bin/ai-editor-mcp" <<EOF
#!/usr/bin/env sh
set -eu

INSTALL_ROOT=\$(CDPATH= cd -- "\$(dirname -- "\$0")/.." && pwd)

if [ -z "\${AI_EDITOR_HOME:-}" ]; then
  AI_EDITOR_HOME="\${INSTALL_ROOT}"
  export AI_EDITOR_HOME
fi

if [ -z "\${AI_EDITOR_JAVA_EXECUTABLE:-}" ]; then
  AI_EDITOR_JAVA_EXECUTABLE=${JAVA_LITERAL}
  export AI_EDITOR_JAVA_EXECUTABLE
fi

exec ${NODE_LITERAL} "\${INSTALL_ROOT}/server/dist/index.js"
EOF
chmod +x "${STAGE_DIR}/bin/ai-editor-mcp"

if [[ -e "${AI_EDITOR_HOME}" ]]; then
  mv "${AI_EDITOR_HOME}" "${PREVIOUS_DIR}"
fi
mv "${STAGE_DIR}" "${AI_EDITOR_HOME}"
INSTALL_COMPLETE=1

log "installed at ${AI_EDITOR_HOME}"
log "MCP command: ${AI_EDITOR_HOME}/bin/ai-editor-mcp"

if ((CONFIGURE_CLIENTS == 1)); then
  log "configuring detected AI clients"
  AI_EDITOR_HOME="${AI_EDITOR_HOME}" "${SCRIPT_DIR}/configure.sh" ||
    fail "installation completed, but client configuration failed"
fi
