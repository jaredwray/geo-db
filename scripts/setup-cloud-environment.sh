#!/usr/bin/env bash
# setup-cloud-environment.sh — Aikido Safe Chain bootstrap for Codespaces, Cursor Cloud Agents,
# Claude Code on the web, and Codex cloud.
#
# Safe Chain shims the npm and Python package managers. This script installs it, then runs the
# frozen install of every tracked lockfile: pnpm-lock.yaml, uv.lock, and poetry.lock. A root
# with only requirements files gets the shims and no install.
#
# Fail closed: never install dependencies unless Safe Chain shims are on PATH.
# Copied into the target repo as scripts/setup-cloud-environment.sh.

set -euo pipefail

export SAFE_CHAIN_VERSION="1.5.20"
SAFE_CHAIN_INSTALLER_SHA256="0ad25efe15d1fa56105157a454d647223e78eb0c53d1f85e3d10afcd722e7bfd"
SAFE_CHAIN_INSTALLER_URL="https://github.com/AikidoSec/safe-chain/releases/download/${SAFE_CHAIN_VERSION}/install-safe-chain.sh"
SAFE_CHAIN_SHIMS="${HOME}/.safe-chain/shims"
SAFE_CHAIN_BIN="${HOME}/.safe-chain/bin"

persist_shim_path() {
  local rc="$1"
  local line="export PATH=\"${SAFE_CHAIN_SHIMS}:${SAFE_CHAIN_BIN}:\$PATH\""
  if [[ -f "$rc" ]] && grep -Fqx -- "$line" "$rc"; then
    return 0
  fi
  mkdir -p "$(dirname "$rc")"
  printf '\n# Aikido Safe Chain shims\n%s\n' "$line" >> "$rc"
}

# Claude Code starts each Bash command from a shell snapshot taken at launch, not the rc files,
# and runs CLAUDE_ENV_FILE before every command instead. A failed SessionStart hook does not stop
# the session, so the shims go on its PATH before anything here can fail, holding stubs that
# refuse to run until Safe Chain's setup-ci replaces them.
if [[ -n "${CLAUDE_ENV_FILE:-}" ]]; then
  mkdir -p "$SAFE_CHAIN_SHIMS"
  for cmd in npm npx pnpm pnpx pip pip3 pipx uv uvx poetry pdm; do
    if [[ ! -e "${SAFE_CHAIN_SHIMS}/${cmd}" ]]; then
      printf '#!/bin/sh\necho "error: Safe Chain is not set up, so %s is blocked; run bash ./scripts/setup-cloud-environment.sh" >&2\nexit 1\n' \
        "$cmd" > "${SAFE_CHAIN_SHIMS}/${cmd}"
      chmod +x "${SAFE_CHAIN_SHIMS}/${cmd}"
    fi
  done
  # `python -m pip` never reaches the pip stub, so python and python3 get one that runs Python
  # but refuses a package manager run as a module.
  python_stub=$(cat <<'STUB'
#!/usr/bin/env bash
cmd="__CMD__"
blocked() {
  echo "error: Safe Chain is not set up, so ${cmd} -m $1 is blocked; run bash ./scripts/setup-cloud-environment.sh" >&2
  exit 1
}
block_module() {
  case "${1%%.*}" in
    pip|pipx|uv|poetry|pdm) blocked "$1" ;;
  esac
}
prev=""
for arg in "$@"; do
  if [[ "$prev" == "-m" ]]; then
    block_module "$arg"
    break
  fi
  if [[ "$prev" == "skip" ]]; then
    prev=""
    continue
  fi
  case "$arg" in
    --check-hash-based-pycs)
      prev="skip"
      ;;
    -- | - | -c | -c*)
      break
      ;;
    --*)
      ;;
    -*)
      cluster="${arg#-}"
      while [[ -n "$cluster" ]]; do
        opt="${cluster:0:1}"
        cluster="${cluster:1}"
        case "$opt" in
          m)
            if [[ -n "$cluster" ]]; then
              block_module "$cluster"
              prev="stop"
            else
              prev="-m"
            fi
            break
            ;;
          c)
            prev="stop"
            break
            ;;
          W|X)
            if [[ -z "$cluster" ]]; then
              prev="skip"
            fi
            break
            ;;
        esac
      done
      if [[ "$prev" == "stop" ]]; then
        break
      fi
      ;;
    *)
      break
      ;;
  esac
done
# Print PATH without this stub directory. An empty entry is the current directory.
path_without_shim() {
  local entry trimmed lookup phys newpath="" rest="${PATH:-}:"
  local dir shimdir
  case "$0" in
    */*) dir="${0%/*}" ;;
    *) dir="." ;;
  esac
  dir="${dir:-/}"
  shimdir=$(CDPATH= cd -- "$dir" 2>/dev/null && pwd -P || true)
  shimdir="${shimdir%/}"
  while [[ -n "$rest" ]]; do
    entry="${rest%%:*}"
    rest="${rest#*:}"
    trimmed="${entry%/}"
    lookup="$trimmed"
    if [[ -z "$lookup" ]]; then
      lookup="."
    fi
    if [[ -n "$shimdir" ]]; then
      if [[ "$lookup" == "$shimdir" ]]; then
        continue
      fi
      phys=$(CDPATH= cd -- "$lookup" 2>/dev/null && pwd -P || true)
      phys="${phys%/}"
      if [[ -n "$phys" && "$phys" == "$shimdir" ]]; then
        continue
      fi
    fi
    newpath="${newpath}${entry}:"
  done
  printf '%s\n' "${newpath%:}"
}
clean="$(path_without_shim)"
if [[ -z "$clean" ]]; then
  echo "error: could not find ${cmd} outside the Safe Chain shims" >&2
  exit 1
fi
real=$(PATH="$clean" command -v "$cmd" || true)
if [[ -z "$real" ]] || [[ "$real" -ef "$0" ]]; then
  echo "error: could not find ${cmd} outside the Safe Chain shims" >&2
  exit 1
fi
exec "$real" "$@"
STUB
  )
  for cmd in python python3; do
    if [[ ! -e "${SAFE_CHAIN_SHIMS}/${cmd}" ]]; then
      printf '%s\n' "${python_stub//__CMD__/$cmd}" > "${SAFE_CHAIN_SHIMS}/${cmd}"
      chmod +x "${SAFE_CHAIN_SHIMS}/${cmd}"
    fi
  done
  persist_shim_path "$CLAUDE_ENV_FILE"
fi

if git_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  cd "$git_root"
fi

# Tracked files with these names at any depth; outside a git checkout, the current directory only.
find_files() {
  local name file
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    for name in "$@"; do
      git ls-files -- ":(glob)**/${name}"
    done
  else
    for name in "$@"; do
      for file in $name; do
        if [[ -e "$file" ]]; then
          printf '%s\n' "$file"
        fi
      done
    done
  fi
}

lockfiles=()
while IFS= read -r lockfile; do
  lockfiles+=("$lockfile")
done < <(find_files pnpm-lock.yaml uv.lock poetry.lock)
requirements=$(find_files 'requirements*.txt' 'requirements*.in')

if [[ ${#lockfiles[@]} -eq 0 && -z "$requirements" ]]; then
  echo "error: no pnpm-lock.yaml, uv.lock, poetry.lock, or requirements file found; refusing to install without a frozen lockfile" >&2
  exit 1
fi

# Print the first lockfile with this name; fail when there is none.
first_lock() {
  local lockfile
  for lockfile in ${lockfiles[@]+"${lockfiles[@]}"}; do
    if [[ "${lockfile##*/}" == "$1" ]]; then
      printf '%s\n' "$lockfile"
      return 0
    fi
  done
  return 1
}

# Print PATH without the Safe Chain shim directory. An empty entry is the current directory.
path_without_shims() {
  local entry trimmed lookup phys newpath="" rest="${PATH:-}:"
  local shimdir="${SAFE_CHAIN_SHIMS%/}"
  local phys_shim=""
  if [[ -d "$shimdir" ]]; then
    phys_shim=$(CDPATH= cd -- "$shimdir" 2>/dev/null && pwd -P || true)
    phys_shim="${phys_shim%/}"
  fi
  while [[ -n "$rest" ]]; do
    entry="${rest%%:*}"
    rest="${rest#*:}"
    trimmed="${entry%/}"
    lookup="$trimmed"
    if [[ -z "$lookup" ]]; then
      lookup="."
    fi
    if [[ -n "$shimdir" ]]; then
      if [[ "$lookup" == "$shimdir" ]]; then
        continue
      fi
      if [[ -n "$phys_shim" ]]; then
        phys=$(CDPATH= cd -- "$lookup" 2>/dev/null && pwd -P || true)
        phys="${phys%/}"
        if [[ -n "$phys" && "$phys" == "$phys_shim" ]]; then
          continue
        fi
      fi
    fi
    newpath="${newpath}${entry}:"
  done
  printf '%s\n' "${newpath%:}"
}

# True when the tool is on PATH outside the Safe Chain shims.
real_tool() {
  local clean
  clean="$(path_without_shims)"
  if [[ -z "$clean" ]]; then
    return 1
  fi
  PATH="$clean" command -v "$1" >/dev/null
}

if pnpm_lock=$(first_lock pnpm-lock.yaml); then
  pnpm_manifest="$(dirname "$pnpm_lock")/package.json"
  if ! real_tool pnpm \
    && [[ -f "$pnpm_manifest" ]] \
    && grep -q '"packageManager"' "$pnpm_manifest" \
    && command -v corepack >/dev/null; then
    mkdir -p "$SAFE_CHAIN_BIN"
    corepack enable --install-directory "$SAFE_CHAIN_BIN" pnpm
    export PATH="${SAFE_CHAIN_BIN}:${PATH}"
  fi

  if ! real_tool pnpm; then
    echo "error: pnpm is required on PATH before Safe Chain can wrap it" >&2
    exit 1
  fi
fi

installer=$(mktemp)
trap 'rm -f "$installer"' EXIT

curl -fsSL "$SAFE_CHAIN_INSTALLER_URL" -o "$installer"
echo "${SAFE_CHAIN_INSTALLER_SHA256}  ${installer}" | sha256sum -c -

# NVM auto-selects from the current directory when sourced. Run outside the
# repository so .nvmrc cannot break the installer's optional legacy scan.
(
  cd /
  sh "$installer" --ci
)

export PATH="${SAFE_CHAIN_SHIMS}:${SAFE_CHAIN_BIN}:${PATH}"

# The installer stops when this version is already present.
# It can find that version outside the default directory.
# Call setup-ci on every run. A retry can then replace the stubs.
if [[ -x "${SAFE_CHAIN_BIN}/safe-chain" ]]; then
  safe_chain="${SAFE_CHAIN_BIN}/safe-chain"
else
  safe_chain="$(command -v safe-chain || true)"
fi
if [[ -z "${safe_chain}" ]]; then
  echo "error: safe-chain is not installed" >&2
  exit 1
fi
(
  cd /
  "${safe_chain}" setup-ci
)

# The generated shims remove their directory from PATH.
# A nested pnpm install then skips Safe Chain.
# This shim keeps that directory on PATH.
# python and python3 stay. They block python -m pip.
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
shim_template="${script_dir}/safe-chain-shim.sh"
if [[ ! -f "$shim_template" ]]; then
  echo "error: the Safe Chain shim is missing" >&2
  exit 1
fi
found=0
for target in "${SAFE_CHAIN_SHIMS}"/*; do
  if [[ ! -f "$target" ]]; then
    continue
  fi
  case "${target##*/}" in
    python|python3) continue ;;
  esac
  cp "$shim_template" "$target"
  chmod 755 "$target"
  found=1
done
if [[ "$found" -ne 1 ]]; then
  echo "error: Safe Chain did not create shims" >&2
  exit 1
fi

persist_shim_path "${HOME}/.profile"
persist_shim_path "${HOME}/.bashrc"
persist_shim_path "${HOME}/.zshrc"

if [[ -n "${GITHUB_PATH:-}" ]]; then
  printf '%s\n' "$SAFE_CHAIN_SHIMS" >> "$GITHUB_PATH"
  printf '%s\n' "$SAFE_CHAIN_BIN" >> "$GITHUB_PATH"
fi

# uv and Poetry can come from pipx once the shims are in place, so that install is protected too.
for tool in uv poetry; do
  if ! lockfile=$(first_lock "${tool}.lock"); then
    continue
  fi
  if ! real_tool "$tool" && real_tool pipx; then
    mkdir -p "$SAFE_CHAIN_BIN"
    PIPX_BIN_DIR="$SAFE_CHAIN_BIN" pipx install "$tool"
  fi
  if ! real_tool "$tool"; then
    echo "error: ${tool} is required on PATH to install from ${lockfile}" >&2
    exit 1
  fi
done

if [[ ${#lockfiles[@]} -eq 0 ]]; then
  pip safe-chain-verify
fi

for lockfile in ${lockfiles[@]+"${lockfiles[@]}"}; do
  root=$(dirname "$lockfile")
  case "${lockfile##*/}" in
    pnpm-lock.yaml)
      pnpm safe-chain-verify
      (cd "$root" && pnpm install --frozen-lockfile)
      ;;
    uv.lock)
      uv safe-chain-verify
      (cd "$root" && uv sync --locked)
      ;;
    poetry.lock)
      poetry safe-chain-verify
      (cd "$root" && poetry sync)
      ;;
  esac
done
