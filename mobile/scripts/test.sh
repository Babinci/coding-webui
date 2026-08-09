#!/usr/bin/env bash
set -euo pipefail

mobile_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
classes="$mobile_dir/build/contract-tests"
javac_bin="${JAVA_HOME:+$JAVA_HOME/bin/}javac"
java_bin="${JAVA_HOME:+$JAVA_HOME/bin/}java"
if [[ ! -x "$javac_bin" ]]; then javac_bin="$(command -v javac || true)"; fi
if [[ ! -x "$java_bin" ]]; then java_bin="$(command -v java || true)"; fi
if [[ ! -x "$javac_bin" || ! -x "$java_bin" ]]; then
  printf 'JDK 17 is required (set JAVA_HOME).\n' >&2
  exit 1
fi
rm -rf -- "$classes"
mkdir -p -- "$classes"

"$javac_bin" -d "$classes" \
  "$mobile_dir/app/src/main/java/dev/copernicus/remote/ConnectionSettings.java" \
  "$mobile_dir/app/src/main/java/dev/copernicus/remote/Credentials.java" \
  "$mobile_dir/app/src/main/java/dev/copernicus/remote/CredentialPayload.java" \
  "$mobile_dir/app/src/main/java/dev/copernicus/remote/NativeVoiceEvent.java" \
  "$mobile_dir/app/src/test/java/dev/copernicus/remote/ContractTest.java"
"$java_bin" -ea -cp "$classes" dev.copernicus.remote.ContractTest
