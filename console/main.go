// balsa console: a window onto a balsa cluster, and a way to change it that
// stays GitOps. It reads the cluster (read-only RBAC) and stages every change
// as a pull request against the config repo's apps/ folder.
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

//go:embed all:web/dist
var webDist embed.FS

type Source interface {
	Snapshot(ctx context.Context) (*Snapshot, error)
}

type server struct {
	src    Source
	git    Git
	repo   Repo
	domain string
	lan    []string
	argo   string
	auth   *auth
	dns    Resolver // nil: no DNS server to ask

	// What the console may do to the cluster directly (BALSA_ACTIONS), and
	// what does it. Nil act: nothing.
	actions []string
	act     Actor

	mu   sync.RWMutex
	snap *Snapshot
	err  error

	// Reading the cluster lists every pod, service, event and Argo CD
	// Application, so it only runs while someone is looking: after idle with
	// no request for a snapshot, the loop stops reading, and the next request
	// reads before it answers. 0: read on every tick.
	idle     time.Duration
	seen     atomic.Int64 // last /api/snapshot request, unix nanoseconds
	readMu   sync.Mutex   // one read at a time
	interval time.Duration
	kick     chan struct{} // read the cluster now
}

// refresh: read the cluster again soon, to show what an action did.
func (s *server) refresh() {
	if s.kick == nil {
		return
	}
	select {
	case s.kick <- struct{}{}:
	default:
	}
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

// githubAuth picks the console's GitHub credentials from the environment:
// a GitHub App (GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY, optionally
// GITHUB_APP_INSTALLATION_ID), or a token (GITHUB_TOKEN). Neither: read-only.
func githubAuth() (tokenSource, error) {
	id, key := os.Getenv("GITHUB_APP_ID"), os.Getenv("GITHUB_APP_PRIVATE_KEY")
	switch {
	case id != "" && key != "":
		return newAppToken(id, os.Getenv("GITHUB_APP_INSTALLATION_ID"), key)
	case id != "" || key != "":
		return nil, errors.New("a GitHub App needs both GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY")
	case os.Getenv("GITHUB_TOKEN") != "":
		return staticToken(os.Getenv("GITHUB_TOKEN")), nil
	}
	return nil, nil
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	// A Wake-on-LAN Job runs this image too (power.go).
	if len(os.Args) > 1 && os.Args[1] == "wol" {
		if err := wakeOnLAN(os.Args[2:]); err != nil {
			slog.Error("wol", "err", err)
			os.Exit(1)
		}
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err := run(ctx, os.Args[1:], nil)
	var se stepError
	switch {
	case err == nil:
	case errors.Is(err, flag.ErrHelp):
		os.Exit(0)
	case errors.As(err, &se):
		slog.Error(se.step, "err", se.err)
		os.Exit(1)
	default: // a bad flag; the flag set has said so
		os.Exit(2)
	}
}

// stepError is a failure to start, named after the step that failed.
type stepError struct {
	step string
	err  error
}

func (e stepError) Error() string { return e.step + ": " + e.err.Error() }
func (e stepError) Unwrap() error { return e.err }

// run starts the console and serves until ctx is done. ready, if set, is told
// the address it listens on.
func run(ctx context.Context, args []string, ready func(net.Addr)) error {
	flags := flag.NewFlagSet(os.Args[0], flag.ContinueOnError)
	var (
		listen     = flags.String("listen", env("LISTEN", ":8080"), "address to serve on")
		demo       = flags.Bool("demo", env("BALSA_DEMO", "") == "true", "serve a pretend cluster and repo")
		fixture    = flags.String("fixture", env("BALSA_FIXTURE", ""), "serve a cluster and repo captured by capture-fixture.sh from this folder")
		kubeconfig = flags.String("kubeconfig", "", "kubeconfig when running outside the cluster")
		static     = flags.String("static", "", "serve the frontend from this directory instead of the embedded build")
		interval   = flags.Duration("interval", 4*time.Second, "how often to read the cluster while someone is looking")
		idle       = flags.Duration("idle", 2*time.Minute, "stop reading the cluster after this long without a page asking (0: never stop)")
	)
	if err := flags.Parse(args); err != nil {
		return err
	}
	log := slog.Default()

	s := &server{
		idle:     *idle,
		interval: *interval,
		domain:   env("BALSA_DOMAIN", ""),
		argo:     env("BALSA_ARGOCD_URL", ""),
		repo: Repo{
			URL:      env("BALSA_REPO_URL", ""),
			Branch:   env("BALSA_REPO_BRANCH", "main"),
			AppsPath: strings.Trim(env("BALSA_APPS_PATH", "apps"), "/"),
			// Only with the forwards or the firewall policies themselves to read.
			ForwardsPath: map[bool]string{true: strings.Trim(env("BALSA_ROUTER_FORWARDS_PATH", ""), "/")}[env("BALSA_ROUTER_FORWARDS", "")+env("BALSA_ROUTER_POLICIES", "") != ""],
			DNSFile:      strings.Trim(env("BALSA_DNS_FILE", ""), "/"),
			UpgradesFile: strings.Trim(env("BALSA_UPGRADES_FILE", ""), "/"),
			// Only with the devices themselves to read.
			DevicesPath: map[bool]string{true: strings.Trim(env("BALSA_NETWORK_DEVICES_PATH", ""), "/")}[env("BALSA_NETWORK_DEVICES", "") != ""],
		},
		kick: make(chan struct{}, 1),
	}
	for _, a := range strings.Split(env("BALSA_ACTIONS", ""), ",") {
		switch a = strings.TrimSpace(a); a {
		case "":
		case "nodes", "power", "network":
			s.actions = append(s.actions, a)
		default:
			return stepError{"BALSA_ACTIONS", errors.New("unknown action " + strconv.Quote(a) + " (want: nodes, power, network)")}
		}
	}
	a, err := authFromEnv()
	if err != nil {
		return stepError{"sign-in", err}
	}
	s.auth = a
	if a.mode == "none" && !*demo && *fixture == "" {
		log.Warn("no sign-in (set OIDC_ISSUER, or BALSA_AUTH=proxy behind oauth2-proxy): anyone who can reach the console can use it")
	}
	if v := env("BALSA_LAN_CIDRS", ""); v != "" {
		s.lan = strings.Split(v, ",")
	}
	if s.argo == "" && s.domain != "" {
		s.argo = "https://argocd." + s.domain
	}

	if *fixture != "" {
		f, err := newFixture(*fixture)
		if err != nil {
			return stepError{"fixture", err}
		}
		if v := env("BALSA_DEMO_MERGE_IN", ""); v != "" {
			if f.mergeIn, err = time.ParseDuration(v); err != nil {
				return stepError{"BALSA_DEMO_MERGE_IN", err}
			}
		}
		s.src, s.git, s.repo, s.act = f, f, f.repoInfo, f
		if os.Getenv("BALSA_ACTIONS") == "" {
			s.actions = []string{"nodes", "power", "network"} // pretend: nothing reaches the cluster
		}
		s.argo = firstNonEmpty(env("BALSA_ARGOCD_URL", ""), f.argo)
		log.Info("fixture mode: a captured cluster and repo", "from", *fixture)
	} else if *demo {
		d := newDemo()
		// For tests: proposals merge sooner, or the repo is read-only.
		if v := env("BALSA_DEMO_MERGE_IN", ""); v != "" {
			if d.mergeIn, err = time.ParseDuration(v); err != nil {
				return stepError{"BALSA_DEMO_MERGE_IN", err}
			}
		}
		s.src, s.git, s.act = d, d, d
		if os.Getenv("BALSA_ACTIONS") == "" && env("BALSA_DEMO_READONLY", "") != "true" {
			s.actions = []string{"nodes", "power", "network"}
		}
		s.domain, s.argo = demoDomain, "https://argocd."+demoDomain
		s.repo = Repo{URL: demoRepoURL, Branch: "main", AppsPath: demoAppsPath, Writable: true, ForwardsPath: demoForwardsPath, DNSFile: demoDNSFile, UpgradesFile: demoUpgradesFile, DevicesPath: demoDevicesPath}
		s.dns = d
		if env("BALSA_DEMO_READONLY", "") == "true" {
			s.repo.Writable = false
		}
		log.Info("demo mode: a pretend cluster and repo")
	} else {
		k, err := newKube(*kubeconfig, env("BALSA_ARGOCD_NAMESPACE", "argocd"))
		if err != nil {
			return stepError{"kubernetes", err}
		}
		for _, g := range []struct {
			to  **schema.GroupVersionResource
			env string
		}{
			{&k.forwards, "BALSA_ROUTER_FORWARDS"}, {&k.controller, "BALSA_ROUTER"},
			{&k.policies, "BALSA_ROUTER_POLICIES"}, {&k.zones, "BALSA_ROUTER_ZONES"}, {&k.networks, "BALSA_ROUTER_NETWORKS"},
			{&k.devices, "BALSA_NETWORK_DEVICES"},
		} {
			if *g.to, err = parseGVR(os.Getenv(g.env)); err != nil {
				break
			}
		}
		if err != nil {
			return stepError{"router", err}
		}
		k.backupCfg = BackupConfig{Endpoint: env("BALSA_BACKUP_ENDPOINT", ""), Bucket: env("BALSA_BACKUP_BUCKET", "")}
		k.host = hostJob{Namespace: env("BALSA_HOST_NAMESPACE", "kube-system"), Image: env("BALSA_HOST_IMAGE", "ubuntu:24.04")}
		if k.power, err = parsePowerConfig(os.Getenv("BALSA_POWER")); err != nil {
			return stepError{"BALSA_POWER", err}
		}
		k.selfImage = os.Getenv("BALSA_SELF_IMAGE")
		if k.datastoreSrc, err = parseDatastoreSource(os.Getenv("BALSA_DATASTORE")); err != nil {
			return stepError{"BALSA_DATASTORE", err}
		}
		if k.devices != nil && k.devices.Group != "" {
			annDevice = k.devices.Group + "/"
		}
		if sc := env("BALSA_SITE_CHECKS", "on"); sc != "off" && sc != "false" {
			every, err := time.ParseDuration(env("BALSA_SITE_CHECK_INTERVAL", "60s"))
			if err != nil || every < 5*time.Second {
				return stepError{"BALSA_SITE_CHECK_INTERVAL", fmt.Errorf("%q: want a duration of 5s or more", env("BALSA_SITE_CHECK_INTERVAL", ""))}
			}
			k.sites = newSiteChecker(every)
			go k.sites.run(ctx)
		}
		s.src, s.act = k, k
		if v := env("BALSA_DNS_SERVER", ""); v != "" {
			pub := env("BALSA_DNS_PUBLIC", "1.1.1.1")
			if pub == "none" {
				pub = ""
			}
			s.dns = newNetResolver(v, pub)
		}
		if s.repo.URL != "" {
			auth, err := githubAuth()
			if err != nil {
				return stepError{"github credentials", err}
			}
			gh, err := newGitHub(s.repo.URL, s.repo.Branch, s.repo.AppsPath, auth, env("GITHUB_API_URL", ""))
			if err != nil {
				return stepError{"config repo", err}
			}
			gh.forwardsPath, gh.dnsFile, gh.upgradesFile, gh.devicesPath = s.repo.ForwardsPath, s.repo.DNSFile, s.repo.UpgradesFile, s.repo.DevicesPath
			s.git, s.repo.Writable = gh, gh.Writable()
		}
	}

	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		return stepError{"serve", err}
	}
	go s.loop(ctx, *interval)

	var web fs.FS
	if *static != "" {
		web = os.DirFS(*static)
	} else {
		web, _ = fs.Sub(webDist, "web/dist")
	}

	srv := &http.Server{Addr: *listen, Handler: s.routes(web), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(sctx)
	}()
	log.Info("listening", "addr", *listen)
	if ready != nil {
		ready(ln.Addr())
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return stepError{"serve", err}
	}
	return nil
}

// routes is the console's whole HTTP surface: the API, the frontend, and
// sign-in and browser hardening around them.
func (s *server) routes(web fs.FS) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("GET /api/snapshot", s.handleSnapshot)
	mux.HandleFunc("GET /api/repo", s.handleRepo)
	mux.HandleFunc("POST /api/proposals", s.handlePropose)
	mux.HandleFunc("GET /api/dns", s.handleDNS)
	mux.HandleFunc("POST /api/nodes/{node}/{action}", s.handleNodeAction)
	mux.HandleFunc("POST /api/network/devices/{namespace}/{device}/{action}", s.handleDeviceAction)
	// Not an API call: JSON, not the frontend's page.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such API call: " + r.Method + " " + r.URL.Path})
	})
	mux.Handle("/", spa(web))
	return secure(s.auth.wrap(mux))
}

// loop reads the cluster once at start, then every tick while someone is
// looking (see idle).
func (s *server) loop(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if s.watched() {
			s.read(ctx, 0)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-s.kick:
		}
	}
}

// watched: a page asked for a snapshot within the last idle, or there's no
// snapshot yet, or idle is off.
func (s *server) watched() bool {
	if s.idle <= 0 {
		return true
	}
	s.mu.RLock()
	none := s.snap == nil && s.err == nil
	s.mu.RUnlock()
	return none || time.Since(time.Unix(0, s.seen.Load())) < s.idle
}

// read reads the cluster unless the snapshot is younger than maxAge (0: read
// regardless). One read at a time: a request that waits on the loop's read
// gets that read's result instead of starting another.
func (s *server) read(ctx context.Context, maxAge time.Duration) {
	s.readMu.Lock()
	defer s.readMu.Unlock()
	if maxAge > 0 {
		s.mu.RLock()
		fresh := s.snap != nil && s.err == nil && time.Since(s.snap.Time) < maxAge
		s.mu.RUnlock()
		if fresh {
			return
		}
	}
	snap, err := s.src.Snapshot(ctx)
	if err != nil {
		slog.Warn("snapshot", "err", err)
	}
	s.mu.Lock()
	if err == nil {
		s.snap = snap
	}
	s.err = err
	s.mu.Unlock()
}

// repoFor: the config repo as this person sees it: read-only if the
// console has no GitHub credentials, or they aren't in a group that may
// stage changes.
func (s *server) repoFor(id identity) Repo {
	r := s.repo
	switch {
	case !r.Writable:
		r.ReadOnly = "no GitHub credentials: the console can't stage changes"
	case !s.auth.canWrite(id):
		r.Writable = false
		r.ReadOnly = "only members of " + strings.Join(s.auth.writers, ", ") + " can stage changes"
	}
	return r
}

func (s *server) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	s.seen.Store(time.Now().UnixNano())
	if s.idle > 0 {
		// After an idle stretch the snapshot is old: read before answering,
		// so the page never shows minutes-old state. Not cancelled with the
		// request: the result is shared (Snapshot has its own timeout).
		s.read(context.WithoutCancel(r.Context()), 2*s.interval)
	}
	s.mu.RLock()
	snap, err := s.snap, s.err
	s.mu.RUnlock()
	if snap == nil {
		msg := "reading the cluster..."
		if err != nil {
			msg = err.Error()
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": msg})
		return
	}
	out := *snap
	out.Cluster.Domain = firstNonEmpty(s.domain, out.Cluster.Domain)
	id := who(r)
	out.Cluster.Repo = s.repoFor(id)
	out.Cluster.ArgoCD = s.argo
	if len(s.lan) > 0 {
		out.Cluster.LANCIDRs = s.lan
	}
	out.Cluster.User = id.Name
	out.Cluster.SignOut = s.auth.signOut()
	out.Cluster.Actions = s.actionsFor(id)
	if err != nil {
		out.Warnings = append(out.Warnings, "stale: "+err.Error())
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *server) handleRepo(w http.ResponseWriter, r *http.Request) {
	if s.git == nil {
		writeJSON(w, http.StatusOK, RepoState{Apps: []AppFile{}, Proposals: []Proposal{}, Error: "no config repo configured (BALSA_REPO_URL)"})
		return
	}
	st, err := s.git.State(r.Context())
	if err != nil {
		writeJSON(w, http.StatusOK, RepoState{Apps: []AppFile{}, Proposals: []Proposal{}, Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *server) handlePropose(w http.ResponseWriter, r *http.Request) {
	id := who(r)
	if repo := s.repoFor(id); s.git == nil || !repo.Writable {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "read-only: " + repo.ReadOnly})
		return
	}
	var req ProposeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad request: " + err.Error()})
		return
	}
	rules := s.rules()
	if err := s.deviceFiles(r.Context(), &rules, req); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if err := validateChanges(&req, rules); err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": err.Error()})
		return
	}
	res, err := s.git.Propose(r.Context(), req, id.Name)
	if err != nil {
		slog.Warn("propose", "err", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	slog.Info("proposed", "pr", res.Number, "branch", res.Branch, "user", id.Name)
	writeJSON(w, http.StatusCreated, res)
}

// rules: what a proposal may change. Router objects may be written if a
// folder is set for them and the router's objects of that kind are known
// (their kind and shape come from the cluster).
func (s *server) rules() Rules {
	r := Rules{AppsPath: s.repo.AppsPath, DNSFile: s.repo.DNSFile, UpgradesFile: s.repo.UpgradesFile}
	if s.repo.ForwardsPath == "" {
		return r
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.snap == nil || s.snap.Router == nil {
		return r
	}
	r.RouterPath = s.repo.ForwardsPath
	if t := s.snap.Router.Template; t != nil {
		r.RouterKinds = append(r.RouterKinds, RouterKind{Prefix: ForwardPrefix, APIVersion: t.APIVersion, Kind: t.Kind})
	}
	if fw := s.snap.Router.Firewall; fw != nil && fw.Template != nil {
		r.RouterKinds = append(r.RouterKinds, RouterKind{Prefix: PolicyPrefix, APIVersion: fw.Template.APIVersion, Kind: fw.Template.Kind})
	}
	return r
}

// deviceFiles: when a proposal touches the devices folder, the files there
// as they are, for checking that only spec.firmware changes.
func (s *server) deviceFiles(ctx context.Context, r *Rules, req ProposeRequest) error {
	r.DevicesPath = s.repo.DevicesPath
	if r.DevicesPath == "" {
		return nil
	}
	touches := false
	for _, c := range req.Changes {
		touches = touches || strings.HasPrefix(c.Path, r.DevicesPath+"/")
	}
	if !touches {
		return nil
	}
	st, err := s.git.State(ctx)
	if err != nil {
		return err
	}
	if st.Error != "" {
		return fmt.Errorf("can't read the device files: %s", st.Error)
	}
	r.DeviceFiles = map[string]string{}
	for _, f := range st.Devices {
		r.DeviceFiles[f.Path] = f.Content
	}
	return nil
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

// secure sets browser hardening headers, and makes state-changing requests
// prove they come from the console's own page: a JSON body with a custom
// header, which a cross-site form can't send.
func secure(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("X-Balsa-Console") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "missing X-Balsa-Console header"})
				return
			}
		}
		h.ServeHTTP(w, r)
	})
}

// spa serves the built frontend, with index.html for every route it doesn't
// have a file for.
func spa(root fs.FS) http.Handler {
	files := http.FileServer(http.FS(root))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if f, err := root.Open(p); err == nil {
				f.Close()
				if strings.HasPrefix(p, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				files.ServeHTTP(w, r)
				return
			}
		}
		index, err := fs.ReadFile(root, "index.html")
		if err != nil {
			http.Error(w, "frontend not built: run `npm run build` in console/web", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(index)
	})
}
