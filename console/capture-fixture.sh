#!/usr/bin/env bash
# Capture a live console's view of its cluster and repo into a fixture that
# `go run . --fixture <dir>` replays, for frontend work without the cluster.
#
#   ./capture-fixture.sh [-c kube-context] [-d namespace/deployment] [-e KEY=value ...] [out-dir]
#
# It reads the console Deployment's settings (plain env values only), runs
# this console locally against that cluster with your kubeconfig, signed out
# and read-only use, and saves /api/snapshot and /api/repo. The repo is read
# with `gh auth token` when gh is signed in. Out-dir defaults to .fixture/,
# which git ignores: a capture is one cluster's data, so keep it out of git.
# -e adds or overrides a setting (BALSA_UPGRADES_FILE=..., say, before the
# deployed console has it).
set -euo pipefail
cd "$(dirname "$0")"

ctx="$(kubectl config current-context)"
deploy="balsa-console/balsa-console"
extra=()
while getopts "c:d:e:" o; do
  case $o in
    c) ctx=$OPTARG ;;
    d) deploy=$OPTARG ;;
    e) extra+=("$OPTARG") ;;
    *) sed -n 2,13p "$0"; exit 2 ;;
  esac
done
shift $((OPTIND - 1))
out="${1:-.fixture}"
mkdir -p "$out"

tmp="$(mktemp -d)"
trap 'kill "${pid:-}" "${proxy:-}" 2>/dev/null || true; rm -rf "$tmp"' EXIT
kubectl config view --minify --flatten --context "$ctx" >"$tmp/kubeconfig"

# The deployment's plain env, minus sign-in and GitHub credentials.
envs=()
while IFS='=' read -r k v; do
  [[ -z $k || -z $v ]] && continue
  case $k in OIDC_* | BALSA_AUTH | BALSA_SESSION_KEY | BALSA_URL | GITHUB_* | BALSA_DNS_SERVER) continue ;; esac
  envs+=("$k=$v")
done < <(kubectl --kubeconfig "$tmp/kubeconfig" -n "${deploy%/*}" get deploy "${deploy#*/}" \
  -o jsonpath='{range .spec.template.spec.containers[0].env[*]}{.name}={.value}{"\n"}{end}')
# Traefik's metrics, through the API server (pod IPs aren't reachable from here).
kubectl --kubeconfig "$tmp/kubeconfig" proxy --port 18090 >/dev/null 2>&1 &
proxy=$!
metrics="$(kubectl --kubeconfig "$tmp/kubeconfig" get pods -A -l app.kubernetes.io/name=traefik \
  --field-selector status.phase=Running -o jsonpath='{range .items[*]}http://127.0.0.1:18090/api/v1/namespaces/{.metadata.namespace}/pods/{.metadata.name}:9100/proxy/metrics,{end}')"
[[ -n $metrics ]] && envs+=("BALSA_TRAEFIK_METRICS=${metrics%,}")
# kured's, the same way: which nodes wait for a reboot.
kured="$(kubectl --kubeconfig "$tmp/kubeconfig" get pods -A -l app.kubernetes.io/name=kured \
  --field-selector status.phase=Running -o jsonpath='{range .items[*]}http://127.0.0.1:18090/api/v1/namespaces/{.metadata.namespace}/pods/{.metadata.name}:8080/proxy/metrics,{end}')"
[[ -n $kured ]] && envs+=("BALSA_KURED_METRICS=${kured%,}")
if tok="$(gh auth token 2>/dev/null)"; then envs+=("GITHUB_TOKEN=$tok"); fi
envs+=(${extra[@]+"${extra[@]}"})

[[ -f web/dist/index.html ]] || { mkdir -p web/dist && echo '<!doctype html>' >web/dist/index.html; }
go build -o "$tmp/console" .
port=18089
env -i HOME="$HOME" PATH="$PATH" "${envs[@]}" "$tmp/console" --kubeconfig "$tmp/kubeconfig" \
  --listen "127.0.0.1:$port" >"$tmp/log" 2>&1 &
pid=$!

for _ in $(seq 60); do
  if [[ $(curl -s -o "$out/snapshot.json" -w '%{http_code}' "127.0.0.1:$port/api/snapshot") == 200 ]]; then
    sleep 6 # a second read, for traffic (a rate between two reads)
    curl -sf -o "$out/snapshot.json" "127.0.0.1:$port/api/snapshot"
    curl -sf -o "$out/repo.json" "127.0.0.1:$port/api/repo"
    echo "captured $ctx into $out/ (snapshot $(wc -c <"$out/snapshot.json") bytes, repo $(wc -c <"$out/repo.json") bytes)"
    grep -o '"warnings":\[[^]]*\]' "$out/snapshot.json" || true
    exit 0
  fi
  sleep 1
done
echo "the console never read the cluster:" >&2
cat "$tmp/log" >&2
exit 1
