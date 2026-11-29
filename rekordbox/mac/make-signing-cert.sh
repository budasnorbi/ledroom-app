#!/bin/sh
# One-time: creates a self-signed code-signing identity "StemMixer Local Signing"
# in the login keychain. mac/install.sh signs the StemMixer copy with it, so the
# copy keeps one stable code identity across reinstalls and macOS keeps its
# microphone / camera permission (an ad-hoc signature is identified by its code
# hash, which changes with every install, so macOS asked again each time).
# The private key never leaves the keychain; the temporary files are deleted.
# macOS may ask once whether codesign may use the key: choose "Always Allow".
set -eu
name=${1:-StemMixer Local Signing}
keychain="$HOME/Library/Keychains/login.keychain-db"
if security find-certificate -c "$name" "$keychain" >/dev/null 2>&1; then
  echo "\"$name\" already exists in the login keychain."
  exit 0
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/req.cnf" <<EOF
[req]
distinguished_name = dn
prompt = no
[dn]
CN = $name
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF
# /usr/bin/openssl (LibreSSL) writes a PKCS#12 that `security import` accepts
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$tmp/req.cnf" -extensions ext \
  -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
pass=$(/usr/bin/openssl rand -hex 16)
/usr/bin/openssl pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" -name "$name" \
  -out "$tmp/id.p12" -passout "pass:$pass"
# -T: codesign may use the key without asking every time
security import "$tmp/id.p12" -k "$keychain" -P "$pass" -T /usr/bin/codesign >/dev/null
echo "Created \"$name\" in the login keychain (SHA-1 $(security find-certificate -c "$name" -Z "$keychain" | awk '/SHA-1/ {print $NF}'))."
echo "Run mac/install.sh again (rekordbox closed) to sign the copy with it."
