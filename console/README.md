# balsa console: source

The [console component](../components/console/)'s server and frontend.

- `*.go`: the server. It reads the cluster (`kube.go`, read-only), lists and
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

## API

| | |
|---|---|
| `GET /api/snapshot` | nodes, Applications, pods, services, ingresses, volumes, MetalLB pools, events, usage |
| `GET /api/repo` | the app files and the console's open pull requests |
| `POST /api/proposals` | `{title, body, changes: [{path, content} or {path, delete: true}]}`: one commit on a new branch, and a pull request. Only `<appsPath>/<name>.yaml`, the router's `portforward-<name>.yaml` and `firewall-<name>.yaml` (one object each), and Blocky's values file (`rules.go`). Needs the `X-Balsa-Console: 1` header. |
| `GET /api/dns?name=a&name=b` | each name as the LAN's DNS (Blocky) and a public resolver answer it, up to 100 at once (`dns.go`) |
