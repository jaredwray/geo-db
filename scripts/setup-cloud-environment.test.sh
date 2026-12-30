#!/usr/bin/env bash
# Offline tests of scripts/setup-cloud-environment.sh.
# Each test runs the script as a cloud environment does.
# The tests replace the download and the package managers with local commands.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
script="$root/scripts/setup-cloud-environment.sh"
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
pin="pnpm@12.0.0+sha512.$(printf 'a%.0s' {1..128})"

fail() {
  printf 'FAIL: %s: %s\n' "$case_name" "$1" >&2
  if [[ -f "$box/output" ]]; then
    cat "$box/output" >&2
  fi
  exit 1
}

write_exec() {
  mkdir -p "$(dirname "$1")"
  printf '#!/bin/sh\n%s\n' "$2" > "$1"
  chmod +x "$1"
}

# Make a home directory, a repository, and the local commands for one test.
new_case() {
  case_name="$1"
  box="$tmp/$1"
  shims="$box/home/.safe-chain/shims"
  env_file="$box/env"
  mkdir -p "$box/home" "$box/repo/packages/web" "$box/tools"
  git -C "$box/repo" init -q
  printf '{"packageManager":"%s"}\n' "$pin" > "$box/repo/package.json"
  : > "$box/repo/pnpm-lock.yaml"
  git -C "$box/repo" add -A
  ln -s "$(command -v node)" "$box/tools/node"
  write_exec "$box/tools/python3" 'echo "python3 $*" >> "$LOG"'
  write_exec "$box/real/pnpm" 'echo "unprotected pnpm $*" >> "$LOG"'
  write_exec "$box/tools/curl" 'echo "curl" >> "$LOG"
while [ "$1" != "-o" ]; do shift; done
cp "$INSTALLER" "$2"'
  # The generated shim removes its directory from PATH, as Safe Chain does.
  write_exec "$box/generated-shim" 'PATH=/usr/bin:/bin exec "$HOME/.safe-chain/bin/safe-chain" "${0##*/}" "$@"'
  write_exec "$box/safe-chain" 'if [ "$1" = setup-ci ]; then
  for name in npm npx pnpm pnpx pip pip3 pipx uv uvx poetry pdm python python3; do
    cp "$GENERATED_SHIM" "$HOME/.safe-chain/shims/$name"
  done
  exit 0
fi
echo "safe-chain $* nested=$(command -v pnpm || true)" >> "$LOG"'
  write_exec "$box/installer" 'echo "installer" >> "$LOG"
mkdir -p "$HOME/.safe-chain/bin" "$HOME/.safe-chain/shims"
cp "$SAFE_CHAIN" "$HOME/.safe-chain/bin/safe-chain"'
}

accept_checksum() {
  write_exec "$box/tools/sha256sum" 'cat > /dev/null'
}

# Run a command with only the variables of the test.
in_box() {
  local path="$1"
  shift
  env -i HOME="$box/home" PATH="$path" LOG="$box/log" INSTALLER="$box/installer" \
    SAFE_CHAIN="$box/safe-chain" GENERATED_SHIM="$box/generated-shim" \
    CLAUDE_ENV_FILE="$env_file" ${extra_env:+"$extra_env"} "$@" > "$box/output" 2>&1
}

setup() {
  (cd "$box/repo/${2:-.}" && in_box "$1" bash "$script")
}

# Run a command as Claude Code does. It reads the environment file first.
later() {
  in_box "$box/tools:$box/real:/usr/bin:/bin" bash -c '. "$CLAUDE_ENV_FILE"; "$@"' later "$@"
}

expect_blocked() {
  : > "$box/log"
  if later "$@"; then
    fail "the command ran: $*"
  fi
  grep -q 'Safe Chain is not set up' "$box/output" || fail "no Safe Chain message: $*"
  [[ ! -s "$box/log" ]] || fail "a real command started: $*"
}

extra_env=""

# A failed setup must block each package manager. It must not block Python.
new_case failed-download
write_exec "$box/tools/curl" 'exit 22'
if setup "$box/tools:$box/real:/usr/bin:/bin"; then
  fail "the script passed"
fi
expect_blocked pnpm install
expect_blocked npm install x
expect_blocked python3 -m pip install x
expect_blocked python3 -Im pip install x
expect_blocked python3 -m runpy pip install x
expect_blocked python3 -m cProfile -o out -m pip install x
expect_blocked python3 -m trace --count --module pip install x
: > "$box/log"
later python3 -m venv pip || fail "the stub blocked Python"
grep -qx 'python3 -m venv pip' "$box/log" || fail "Python did not get its arguments"

# The next run must replace the stubs. It starts in a subdirectory.
case_name=retry-after-failure
write_exec "$box/tools/curl" 'while [ "$1" != "-o" ]; do shift; done
cp "$INSTALLER" "$2"'
accept_checksum
: > "$box/log"
setup "$box/tools:$box/real:/usr/bin:/bin" packages/web || fail "the script failed"
grep -qx "safe-chain pnpm install --frozen-lockfile nested=$shims/pnpm" "$box/log" \
  || fail "the install or its nested pnpm did not use Safe Chain"
if grep -q unprotected "$box/log"; then
  fail "pnpm ran without Safe Chain"
fi
[[ $(grep -c '^export PATH' "$box/env") -eq 1 ]] || fail "the PATH line is not there one time"
grep -q '^export PATH' "$box/home/.bashrc" || fail "the shell does not get the PATH line"
cmp -s "$box/generated-shim" "$shims/python3" || fail "python3 does not have the Safe Chain shim"

# The shims stay on PATH when Safe Chain is not there. They must not run the real command.
case_name=safe-chain-is-missing
mv "$box/home/.safe-chain/bin/safe-chain" "$box/moved"
: > "$box/log"
if later pnpm install; then
  fail "pnpm install passed"
fi
grep -q 'safe-chain is not on PATH' "$box/output" || fail "wrong error"
[[ ! -s "$box/log" ]] || fail "a real command started"

# Codespaces and Cursor have no environment file, thus no stubs are there first.
new_case no-environment-file
env_file=""
accept_checksum
setup "$box/tools:$box/real:/usr/bin:/bin" || fail "the script failed"
grep -qx "safe-chain pnpm install --frozen-lockfile nested=$shims/pnpm" "$box/log" \
  || fail "the install or its nested pnpm did not use Safe Chain"

# A changed installer must not run.
new_case wrong-checksum
if setup "$box/tools:$box/real:/usr/bin:/bin"; then
  fail "the script passed"
fi
grep -qx curl "$box/log" || fail "the script did not get the installer"
if grep -q installer "$box/log"; then
  fail "the installer ran"
fi

# A path to the shim directory is not a real pnpm.
new_case shims-are-not-pnpm
accept_checksum
ln -s "$shims" "$box/link"
for entry in "$shims/" "$box/link" "../home/.safe-chain/shims"; do
  if setup "$box/tools:$entry:/usr/bin:/bin"; then
    fail "the script accepted $entry"
  fi
  grep -q 'pnpm is required on PATH' "$box/output" || fail "wrong error for $entry"
done
setup "$box/tools:$box/link:$box/real:/usr/bin:/bin" || fail "the link hid the real pnpm"

# Corepack must not select its default pnpm.
corepack_case() {
  new_case "$1"
  accept_checksum
  write_exec "$box/home/.safe-chain/bin/pnpm" 'echo "unprotected pnpm $*" >> "$LOG"'
}

expect_corepack_refused() {
  if setup "$box/tools:/usr/bin:/bin"; then
    fail "the script passed"
  fi
  grep -q "refusing to run Corepack's default pnpm" "$box/output" || fail "wrong error"
  [[ ! -e "$box/log" ]] || fail "a command ran before the refusal"
}

corepack_case corepack-with-pin
setup "$box/tools:/usr/bin:/bin" || fail "the script refused a pin with a hash"

corepack_case corepack-no-pin
printf '{}\n' > "$box/repo/package.json"
expect_corepack_refused

corepack_case corepack-no-hash
printf '{"packageManager":"pnpm@12.0.0"}\n' > "$box/repo/package.json"
expect_corepack_refused

corepack_case corepack-nested-no-hash
printf '{"packageManager":"pnpm@12.0.0"}\n' > "$box/repo/packages/web/package.json"
: > "$box/repo/packages/web/pnpm-lock.yaml"
git -C "$box/repo" add -A
expect_corepack_refused

corepack_case corepack-ignores-pin
extra_env="COREPACK_ENABLE_PROJECT_SPEC=0"
expect_corepack_refused
extra_env=""

printf 'ok: setup-cloud-environment\n'
