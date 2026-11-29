#!/usr/bin/env bash
# Bootstraps balsa onto an existing cluster: installs Argo CD, gives it access
# to your config repo if that's private, and applies the root Application.
# From then on Argo CD deploys everything else from git.
#
#   ./bootstrap.sh --config ../homelab/balsa/cluster.yaml [--context NAME]
#                  [--repo-token-file FILE] [--dry-run]
#
#   --config           your cluster config (see cluster.example.yaml). Its
#                      directory is <config.path> in your config repo checkout.
#   --context          kubectl context (default: the current one, shown first)
#   --repo-token-file  a file holding a GitHub token with read access to a
#                      private config repo; stored as an Argo CD repository
#                      Secret. Not needed for a public repo.
#   --dry-run          print what would be applied, change nothing
#
# Safe to re-run: every step is an upgrade or an apply.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
config="" context="" token_file="" dry_run=false

die() { echo "bootstrap: $*" >&2; exit 1; }
usage() { sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --config) config=${2:?}; shift 2 ;;
    --context) context=${2:?}; shift 2 ;;
    --repo-token-file) token_file=${2:?}; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage 1 ;;
  esac
done
[ -n "$config" ] || usage 1
[ -f "$config" ] || die "no such file: $config"
for tool in kubectl helm; do
  command -v "$tool" >/dev/null || die "$tool is required"
done

kube=(kubectl)
[ -n "$context" ] && kube+=(--context "$context")
config_dir=$(cd "$(dirname "$config")" && pwd)

# 1. Render the root Application, which also checks the cluster config.
root=$(helm template balsa "$here/charts/bootstrap" -f "$config" \
  --set renderRoot=true --show-only templates/root.yaml) || die "the cluster config doesn't render (above)"
info() { printf '%s\n' "$root" | sed -n "s/^# $1=//p"; }

# The whole config, with config.files, must render too.
all=(-f "$config")
for f in $(info BALSA_CONFIG_FILES); do
  [ -f "$config_dir/$f" ] || die "config.files: no such file: $config_dir/$f"
  all+=(-f "$config_dir/$f")
done
helm template balsa "$here/charts/bootstrap" "${all[@]}" > /dev/null \
  || die "the cluster config (with config.files) doesn't render (above)"

ns=$(info BALSA_ARGOCD_NAMESPACE)
cluster=$("${kube[@]}" config current-context 2>/dev/null || true)
[ -n "$context" ] && cluster=$context
echo "Cluster:      ${cluster:-?} ($("${kube[@]}" get nodes --no-headers 2>/dev/null | wc -l | tr -d ' ') nodes)"
echo "Config repo:  $(info BALSA_CONFIG_REPO) ($(info BALSA_CONFIG_PATH)/)"
echo "Argo CD:      chart $(info BALSA_ARGOCD_CHART) $(info BALSA_ARGOCD_VERSION) in namespace $ns"
echo

if $dry_run; then
  echo "--- root Application (dry run, nothing applied)"
  printf '%s\n' "$root" | grep -v '^# BALSA_'
  exit 0
fi

read -r -p "Install onto this cluster? [y/N] " answer
[ "$answer" = y ] || [ "$answer" = Y ] || exit 1

# 2. Argo CD, with balsa's defaults and your overrides. Argo CD takes the
#    release over from Helm once the root syncs its own Application (same
#    release name and namespace), so this only runs once in practice.
values=(-f "$here/$(info BALSA_ARGOCD_DEFAULTS)")
[ -f "$config_dir/argocd/values.yaml" ] && values+=(-f "$config_dir/argocd/values.yaml")
helm_kube=()
[ -n "$context" ] && helm_kube+=(--kube-context "$context")
helm upgrade --install "$(info BALSA_ARGOCD_RELEASE)" "$(info BALSA_ARGOCD_CHART)" \
  --repo "$(info BALSA_ARGOCD_REPO)" --version "$(info BALSA_ARGOCD_VERSION)" \
  --namespace "$ns" --create-namespace "${values[@]}" "${helm_kube[@]}" --wait --timeout 10m

# 3. Read access to a private config repo.
if [ -n "$token_file" ]; then
  [ -f "$token_file" ] || die "no such file: $token_file"
  "${kube[@]}" -n "$ns" create secret generic repo-config \
    --from-literal=type=git \
    --from-literal=url="$(info BALSA_CONFIG_REPO)" \
    --from-literal=username=git \
    --from-file=password="$token_file" \
    --dry-run=client -o yaml \
    | "${kube[@]}" label --local -f - argocd.argoproj.io/secret-type=repository -o yaml \
    | "${kube[@]}" apply -f -
fi

# 4. The root Application.
printf '%s\n' "$root" | grep -v '^# BALSA_' | "${kube[@]}" apply -f -

cat <<EOF

Done. Argo CD is installing the rest. Watch it with:

  ${kube[*]} -n $ns get applications

Next steps (docs/getting-started.md):
  - Initialize Vault and write the secrets your components need.
  - Point DNS at the ingress controller's address.
EOF
