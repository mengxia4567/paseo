#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
personal_build="${EXPO_PUBLIC_PASEO_PERSONAL_RELEASE:?Missing personal build number}"
personal_version="${PERSONAL_VERSION:?Missing personal version}"
node "$repo_root/scripts/personal-release-version.mjs" validate-build \
  "$personal_version" "$personal_build" >/dev/null
version_code="$(node "$repo_root/scripts/personal-release-version.mjs" android-version-code "$personal_build")"

cd "$(dirname -- "${BASH_SOURCE[0]}")/../packages/app/android"
sed -i -E \
  -e "s/^([[:space:]]*versionCode[[:space:]]+)[0-9]+/\1$version_code/" \
  -e "s/^([[:space:]]*versionName[[:space:]]+)\"[^\"]+\"/\1\"$personal_version\"/" \
  app/build.gradle
sed -i -E '/^[[:space:]]*signingConfig[[:space:]]+signingConfigs\.debug[[:space:]]*$/d' app/build.gradle
grep -q "versionCode $version_code" app/build.gradle
grep -Fq "versionName \"$personal_version\"" app/build.gradle
! grep -Eq '^[[:space:]]*signingConfig[[:space:]]+signingConfigs\.debug[[:space:]]*$' app/build.gradle
daemon_flag=--no-daemon
if [[ "${PASEO_GRADLE_DAEMON:-0}" == 1 ]]; then
  daemon_flag=--daemon
fi
log="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/paseo-gradle.XXXXXX")"
trap 'rm -f "$log"' EXIT
for attempt in 1 2 3; do
  set +e
  ./gradlew :app:assembleRelease "$daemon_flag" --build-cache \
    --max-workers="${PASEO_GRADLE_WORKERS:-1}" --console=plain \
    -Dorg.gradle.parallel=false -PreactNativeArchitectures=arm64-v8a -PpaseoPersonalApk \
    2>&1 | tee "$log"
  status="${PIPESTATUS[0]}"
  set -e
  [[ "$status" == 0 ]] && exit 0
  if [[ "$attempt" -lt 3 ]] &&
    grep -Eq 'Could not resolve|Could not GET|Plugin \[id:|Connection timed out|Read timed out|Temporary failure in name resolution' "$log"; then
    printf 'Gradle dependency resolution failed; retrying (%s/3)...\n' "$attempt" >&2
    sleep $((attempt * 15))
    continue
  fi
  exit "$status"
done
