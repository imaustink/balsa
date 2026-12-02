# balsa console: source

The [console component](../components/console/)'s server and frontend.

- `*.go`: the server. It reads the cluster (`kube.go`; node actions, when
  turned on, in `actions.go` and `power.go`; the LAN's devices in
  `network.go`; site checks in `sites.go`), lists and
  proposes changes to the config repo (`github.go`), and serves the frontend
  embedded from `web/dist`. `demo.go` is a pretend cluster and repo whose
  pull requests merge themselves after 45 seconds.
- `web/`: React and TypeScript, built with Vite. The isometric scenes are
  plain SVG (`web/src/iso/`); the app form, its validation (mirroring
  `charts/app`) and the comment-preserving YAML edits are in
  `web/src/forge/spec.ts`.

## Run it

```sh
cd web && npm ci && npm run build && cd ..
go run . --demo                 # http://localhost:8080, a pretend cluster
go run .                        # your current kubeconfig, read-only
```

Against a real cluster, set `BALSA_REPO_URL` (and `GITHUB_TOKEN` to stage
changes), `BALSA_DOMAIN`, `BALSA_REPO_BRANCH`, `BALSA_APPS_PATH`.

For frontend work, run the server (`go run . --demo`) and `npm run dev` in
`web/`: Vite proxies `/api` to it.

To work against a real cluster's shape without touching it, capture a
fixture from a running console and replay it:

```sh
./capture-fixture.sh -c <kube-context>   # reads the console Deployment's env, saves .fixture/
go run . --fixture .fixture              # that cluster and repo, frozen; timestamps follow the clock
```

`-d namespace/deployment` if the console isn't `balsa-console/balsa-console`;
`-e KEY=value` to add a setting the deployed console doesn't have yet
(`-e BALSA_UPGRADES_FILE=<path>`, say). The capture runs this console
locally with your kubeconfig (Traefik's and kured's metrics through
`kubectl proxy`, the repo through `gh auth token`). In fixture mode,
proposals merge into the repo's files after 45 seconds
(`BALSA_DEMO_MERGE_IN`); the cluster doesn't change, and node actions only
pretend. `.fixture/` is one cluster's data, so git ignores it.

## Tests

```sh
go test ./...                   # the server (needs web/dist; any index.html will do)
cd web
npm test                        # unit tests: src/**/*.test.ts, vitest
npm run coverage                # the same, with coverage
npx playwright install chromium # once
npm run e2e                     # end to end: e2e/, Playwright, against the demo
```

The end-to-end suite builds the frontend and the server into `web/e2e/.bin`,
then starts a demo server of its own for every test, so tests run in parallel
and never see each other's changes. Its proposals merge themselves in 1.5
seconds instead of 45 (`BALSA_DEMO_MERGE_IN`), and `BALSA_DEMO_READONLY=true`
makes it read-only. CI runs the three suites side by side, the end-to-end one
in four shards.

## API

| | |
|---|---|
| `GET /api/snapshot` | nodes, Applications, pods, services, ingresses, volumes, MetalLB pools, events, usage |
| `GET /api/repo` | the app files, the router's and devices' files the console edits, and the console's open pull requests |
| `POST /api/proposals` | `{title, body, changes: [{path, content} or {path, delete: true}]}`: one commit on a new branch, and a pull request. Only `<appsPath>/<name>.yaml`, the router's `portforward-<name>.yaml` and `firewall-<name>.yaml` (one object each), Blocky's values file, and in the devices folder only `spec.firmware` of Device documents (`rules.go`). Needs the `X-Balsa-Console: 1` header. |
| `GET /api/dns?name=a&name=b` | each name as the LAN's DNS (Blocky) and a public resolver answer it, up to 100 at once (`dns.go`) |
| `POST /api/nodes/{node}/{action}` | `cordon`, `uncordon`, `drain`, `reboot`, `shutdown`, or `upgrade` (`{"plan": "nodes-os"}`): straight to the cluster, only with `BALSA_ACTIONS=nodes` and for people who may stage changes (`actions.go`). `power-on` and `power-cycle` need `power` (`power.go`). Needs the `X-Balsa-Console: 1` header. The demo and fixture modes pretend (`nodesim.go`). |
| `POST /api/network/devices/{namespace}/{device}/{action}` | `restart`, `upgrade`, or `power-cycle-port` (`{"port": 5}`): an annotation on the device object, for its operator. Needs `network` in `BALSA_ACTIONS` (`network.go`). |
