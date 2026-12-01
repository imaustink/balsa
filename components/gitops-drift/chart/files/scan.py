#!/usr/bin/env python3
"""Find live objects that nothing in git accounts for.

An object is reported when all of these hold:
  - Argo CD doesn't track it (no argocd.argoproj.io/tracking-id annotation);
  - no controller owns it (no ownerReferences);
  - no allowlist rule matches it.

It reads metadata only (PartialObjectMetadataList), never a Secret's data.

Config (environment):
  KUBE_API        API base URL. Default: in-cluster (https://kubernetes.default.svc,
                  with the ServiceAccount token and CA).
  ALLOWLIST       Path to the allowlist JSON. Default: /config/allowlist.json
Exit status: 0 nothing found, 1 something found, 2 the scan failed.
"""
import json
import os
import re
import ssl
import sys
import urllib.request

TRACKING = "argocd.argoproj.io/tracking-id"
META = "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1"

api = os.environ.get("KUBE_API")
ctx = None
headers = {}
if not api:
    api = "https://kubernetes.default.svc"
    sa = "/var/run/secrets/kubernetes.io/serviceaccount"
    headers["Authorization"] = "Bearer " + open(f"{sa}/token").read().strip()
    ctx = ssl.create_default_context(cafile=f"{sa}/ca.crt")


def get(path, accept="application/json"):
    req = urllib.request.Request(api + path, headers={**headers, "Accept": accept})
    with urllib.request.urlopen(req, context=ctx, timeout=60) as r:
        return json.load(r)


def resources():
    """(path prefix, plural, kind, namespaced) for every listable resource,
    preferred version only."""
    out = []
    core = get("/api/v1")
    out += [("/api/v1", r, False) for r in core.get("resources") or []]
    for g in get("/apis")["groups"]:
        gv = g["preferredVersion"]["groupVersion"]
        try:
            rl = get(f"/apis/{gv}")
        except Exception as e:  # an unavailable aggregated API
            print(f"skip {gv}: {e}", file=sys.stderr)
            continue
        out += [(f"/apis/{gv}", r, True) for r in rl.get("resources") or []]
    res = []
    for prefix, r, grouped in out:
        if "/" in r["name"] or "list" not in r.get("verbs", []):
            continue
        group = prefix.split("/")[2] if grouped else ""
        name = f"{r['name']}.{group}" if group else r["name"]
        res.append((prefix, r["name"], name, r["kind"]))
    return res


rules = json.load(open(os.environ.get("ALLOWLIST", "/config/allowlist.json")))
skip = [re.compile(p) for p in rules.get("skipResources") or []]
# Each rule matches when every key it has matches (full-match regexes):
#   resource, namespace, name: the object's resource (plural.group), namespace
#     ("-" when cluster-scoped) and name;
#   annotation, label: some annotation / label key on the object matches.
# Every rule needs a "reason".
KEYS = ("resource", "namespace", "name", "annotation", "label")
allow = []
for r in rules.get("allow") or []:
    assert r.get("reason"), f"allowlist rule without a reason: {r}"
    allow.append({k: re.compile(r[k]) for k in KEYS if k in r})


def allowed(resource, ns, m):
    fields = {"resource": [resource], "namespace": [ns], "name": [m["name"]],
              "annotation": list(m.get("annotations") or {}),
              "label": list(m.get("labels") or {})}
    for r in allow:
        if all(any(rx.fullmatch(v) for v in fields[k]) for k, rx in r.items()):
            return True
    return False


found = []
try:
    for prefix, plural, resource, kind in resources():
        if any(p.fullmatch(resource) for p in skip):
            continue
        cont = ""
        while True:
            q = "?limit=500" + (f"&continue={cont}" if cont else "")
            try:
                data = get(f"{prefix}/{plural}{q}", META)
            except urllib.error.HTTPError as e:
                if e.code in (403, 404, 405):
                    print(f"skip {resource}: HTTP {e.code}", file=sys.stderr)
                    break
                raise
            for o in data.get("items") or []:
                m = o["metadata"]
                if (m.get("annotations") or {}).get(TRACKING) or m.get("ownerReferences"):
                    continue
                ns = m.get("namespace", "-")
                if not allowed(resource, ns, m):
                    found.append((resource, ns, m["name"], m.get("creationTimestamp", "")))
            cont = data.get("metadata", {}).get("continue")
            if not cont:
                break
except Exception as e:
    print(f"scan failed: {e}", file=sys.stderr)
    sys.exit(2)

for f in sorted(found):
    print("\t".join(f))
print(f"{len(found)} object(s) outside git", file=sys.stderr)
sys.exit(1 if found else 0)
