#!/usr/bin/env bash
set -euo pipefail

: "${PASEO_SIGNING_DIR:?Missing PASEO_SIGNING_DIR}"
: "${UNSIGNED_APK:?Missing UNSIGNED_APK}"
: "${SIGNED_APK:?Missing SIGNED_APK}"
: "${PERSONAL_VERSION:?Missing PERSONAL_VERSION}"
: "${BUILD_NUMBER:?Missing BUILD_NUMBER}"

repo_root="$(cd "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
node "$repo_root/scripts/personal-release-version.mjs" validate-build \
  "$PERSONAL_VERSION" "$BUILD_NUMBER" >/dev/null || {
  printf 'Invalid personal version or build number: %s (build %s)\n' \
    "$PERSONAL_VERSION" "$BUILD_NUMBER" >&2
  exit 1
}
version_code="$(node "$repo_root/scripts/personal-release-version.mjs" android-version-code "$BUILD_NUMBER")"

key="$PASEO_SIGNING_DIR/android-key.pem"
cert="$PASEO_SIGNING_DIR/android-cert.pem"
passphrase="$PASEO_SIGNING_DIR/android-passphrase"

for file in "$key" "$cert" "$passphrase" "$UNSIGNED_APK"; do
  [[ -s "$file" ]] || {
    printf 'Missing required file: %s\n' "$file" >&2
    exit 1
  }
done
[[ ! -e "$SIGNED_APK" ]] || {
  printf 'Refusing to overwrite signed APK: %s\n' "$SIGNED_APK" >&2
  exit 1
}

key_public_hash="$(openssl pkey -in "$key" -passin "file:$passphrase" -pubout -outform DER |
  shasum -a 256 | awk '{print $1}')"
cert_public_hash="$(openssl x509 -in "$cert" -pubkey -noout |
  openssl pkey -pubin -outform DER | shasum -a 256 | awk '{print $1}')"
[[ "$key_public_hash" == "$cert_public_hash" ]] || {
  printf 'Android private key does not match the certificate\n' >&2
  exit 1
}

scratch="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/paseo-sign.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

printf 'Signing %s as %s\n' "$UNSIGNED_APK" "$PERSONAL_VERSION"
openssl pkcs8 -topk8 -nocrypt -outform DER -in "$key" \
  -passin "file:$passphrase" -out "$scratch/android.pk8"
zipalign -f -P 16 4 "$UNSIGNED_APK" "$scratch/aligned.apk"
apksigner sign --key "$scratch/android.pk8" --cert "$cert" \
  --out "$scratch/signed.apk" "$scratch/aligned.apk"

apksigner verify --verbose --print-certs "$scratch/signed.apk"

badging="$(aapt dump badging "$scratch/signed.apk")"
if ! grep -Fq "package: name='sh.paseo' versionCode='$version_code' versionName='$PERSONAL_VERSION'" \
  <<< "$badging"; then
  printf 'Signed APK package metadata does not match %s\n' "$PERSONAL_VERSION" >&2
  head -1 <<< "$badging" >&2
  exit 1
fi
if ! grep -Fq "native-code: 'arm64-v8a'" <<< "$badging"; then
  printf 'Signed APK is not arm64-v8a only\n' >&2
  grep -F 'native-code:' <<< "$badging" >&2 || true
  exit 1
fi
mkdir -p "$(dirname "$SIGNED_APK")"
mv -- "$scratch/signed.apk" "$SIGNED_APK"
