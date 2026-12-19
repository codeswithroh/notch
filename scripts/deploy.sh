#!/usr/bin/env bash
# Build and deploy Notch, the test dollar and its faucet to Stellar testnet.
# Needs Stellar CLI 30+. Writes deployments/testnet.json.
set -euo pipefail
cd "$(dirname "$0")/.."

export STELLAR_CONFIG_HOME="$PWD/.stellar"
CLI=(stellar --config-dir "$PWD/.stellar")
NET=(--network testnet --source deployer)

"${CLI[@]}" keys address deployer >/dev/null 2>&1 ||
  "${CLI[@]}" keys generate deployer --network testnet --fund
DEPLOYER=$("${CLI[@]}" keys address deployer)

stellar contract build
WASM=target/wasm32v1-none/release

NOTCH=$("${CLI[@]}" contract deploy --wasm $WASM/notch.wasm "${NET[@]}")

# The faucet becomes the test dollar's admin, so the pair is deployed once and
# reused. Delete deployments/testnet.json to start over with a new deployer.
FILE=deployments/testnet.json
field() { sed -n "s/.*\"$1\": \"\([^\"]*\)\".*/\1/p" "$FILE" 2>/dev/null; }
if [ "$(field deployer)" = "$DEPLOYER" ]; then
  TOKEN=$(field token)
  FAUCET=$(field faucet)
else
  ASSET="TUSD:$DEPLOYER"
  TOKEN=$("${CLI[@]}" contract asset deploy --asset "$ASSET" "${NET[@]}")
  FAUCET=$("${CLI[@]}" contract deploy --wasm $WASM/faucet.wasm "${NET[@]}" -- --asset "$TOKEN")
  "${CLI[@]}" contract invoke --id "$TOKEN" "${NET[@]}" -- set_admin --new_admin "$FAUCET"
fi

cat > deployments/testnet.json <<JSON
{
  "network": "testnet",
  "passphrase": "Test SDF Network ; September 2015",
  "rpc": "https://soroban-testnet.stellar.org",
  "notch": "$NOTCH",
  "token": "$TOKEN",
  "faucet": "$FAUCET",
  "deployer": "$DEPLOYER",
  "wasmSha256": "$(shasum -a 256 $WASM/notch.wasm | cut -d' ' -f1)"
}
JSON
cat deployments/testnet.json

# The app and scripts read the contract interface from here.
spec() { stellar contract info interface --quiet --wasm "$WASM/$1.wasm" --output xdr-base64; }
printf '{\n  "notch": "%s",\n  "faucet": "%s"\n}\n' "$(spec notch)" "$(spec faucet)" > src/core/spec.json
