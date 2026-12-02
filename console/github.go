package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// BranchPrefix marks the branches (and so the pull requests) the console
// staged, so it can show them as pending changes.
const BranchPrefix = "balsa-console/"

// Git is the config repo: where tenant app files live and where changes are
// proposed. The console never pushes to the base branch, only to its own
// branches, and opens a pull request for each change.
type Git interface {
	State(ctx context.Context) (*RepoState, error)
	Propose(ctx context.Context, req ProposeRequest, user string) (*ProposeResult, error)
}

type GitHub struct {
	api, owner, repo, branch, appsPath string
	forwardsPath                       string      // port forward and firewall policy files; "": none
	dnsFile                            string      // Blocky's values file; "": none
	upgradesFile                       string      // k3s-config's values file; "": none
	devicesPath                        string      // the network's device objects; "": none
	auth                               tokenSource // nil: anonymous, read-only
	http                               *http.Client

	mu     sync.Mutex
	cached *RepoState
	at     time.Time
}

var githubURL = regexp.MustCompile(`^(?:https://|git@)([^/:]+)[/:]([^/]+)/([^/]+?)(?:\.git)?/?$`)

func newGitHub(repoURL, branch, appsPath string, auth tokenSource, api string) (*GitHub, error) {
	m := githubURL.FindStringSubmatch(repoURL)
	if m == nil {
		return nil, fmt.Errorf("can't read owner/repo from %q", repoURL)
	}
	if api == "" {
		if m[1] == "github.com" {
			api = "https://api.github.com"
		} else {
			api = "https://" + m[1] + "/api/v3" // GitHub Enterprise Server
		}
	}
	g := &GitHub{
		api: strings.TrimSuffix(api, "/"), owner: m[2], repo: m[3],
		branch: branch, appsPath: strings.Trim(appsPath, "/"), auth: auth,
		http: &http.Client{Timeout: 20 * time.Second},
	}
	if a, ok := auth.(*appToken); ok {
		a.gh = g
	}
	return g, nil
}

// Writable: the console can push branches and open pull requests.
func (g *GitHub) Writable() bool { return g.auth != nil }

type ghError struct {
	Status  int
	Message string
}

func (e *ghError) Error() string { return fmt.Sprintf("github: %d %s", e.Status, e.Message) }

func (g *GitHub) do(ctx context.Context, method, p string, body, out any) error {
	token := ""
	if g.auth != nil {
		t, err := g.auth.Token(ctx)
		if err != nil {
			return err
		}
		token = t
	}
	return g.doAs(ctx, token, method, p, body, out)
}

// doAs calls the API with the given bearer token (none when empty).
func (g *GitHub) doAs(ctx context.Context, token, method, p string, body, out any) error {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, g.api+p, r)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "balsa-console")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(data, &e)
		return &ghError{resp.StatusCode, firstNonEmpty(e.Message, resp.Status)}
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

func (g *GitHub) repoPath(format string, a ...any) string {
	return fmt.Sprintf("/repos/%s/%s", g.owner, g.repo) + fmt.Sprintf(format, a...)
}

func escapePath(p string) string {
	parts := strings.Split(p, "/")
	for i, s := range parts {
		parts[i] = url.PathEscape(s)
	}
	return strings.Join(parts, "/")
}

type ghContent struct {
	Type     string `json:"type"`
	Name     string `json:"name"`
	Path     string `json:"path"`
	SHA      string `json:"sha"`
	Content  string `json:"content"`
	Encoding string `json:"encoding"`
}

func (g *GitHub) file(ctx context.Context, p, ref string) (*ghContent, error) {
	var c ghContent
	err := g.do(ctx, "GET", g.repoPath("/contents/%s?ref=%s", escapePath(p), url.QueryEscape(ref)), nil, &c)
	if err != nil {
		return nil, err
	}
	if c.Encoding == "base64" {
		b, err := decodeB64(c.Content)
		if err != nil {
			return nil, err
		}
		c.Content = string(b)
	}
	return &c, nil
}

// State lists the app files and the console's open pull requests. Cached for
// a short while: GitHub rate-limits, and the frontend polls.
func (g *GitHub) State(ctx context.Context) (*RepoState, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.cached != nil && time.Since(g.at) < 20*time.Second {
		return g.cached, nil
	}
	st, err := g.load(ctx)
	if err != nil {
		if g.cached != nil {
			stale := *g.cached
			stale.Error = err.Error()
			return &stale, nil
		}
		return nil, err
	}
	g.cached, g.at = st, time.Now()
	return st, nil
}

func (g *GitHub) invalidate() {
	g.mu.Lock()
	g.cached = nil
	g.mu.Unlock()
}

// listYAML reads the YAML files directly in a folder (none if it's missing).
func (g *GitHub) listYAML(ctx context.Context, dir string, keep func(name string) bool) ([]AppFile, error) {
	var list []ghContent
	err := g.do(ctx, "GET", g.repoPath("/contents/%s?ref=%s", escapePath(dir), url.QueryEscape(g.branch)), nil, &list)
	var ge *ghError
	if err != nil && !(errors.As(err, &ge) && ge.Status == 404) {
		return nil, err
	}
	var (
		out []AppFile
		wg  sync.WaitGroup
		mu  sync.Mutex
	)
	for _, c := range list {
		if c.Type != "file" || !(strings.HasSuffix(c.Name, ".yaml") || strings.HasSuffix(c.Name, ".yml")) || !keep(c.Name) {
			continue
		}
		wg.Add(1)
		go func(c ghContent) {
			defer wg.Done()
			f, err := g.file(ctx, c.Path, g.branch)
			if err != nil {
				return
			}
			mu.Lock()
			out = append(out, AppFile{Name: strings.TrimSuffix(strings.TrimSuffix(c.Name, ".yaml"), ".yml"), Path: c.Path, SHA: c.SHA, Content: f.Content})
			mu.Unlock()
		}(c)
	}
	wg.Wait()
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (g *GitHub) load(ctx context.Context) (*RepoState, error) {
	st := &RepoState{Apps: []AppFile{}, Proposals: []Proposal{}, Forwards: []AppFile{}, Policies: []AppFile{}}
	if g.forwardsPath != "" {
		fw, err := g.listYAML(ctx, g.forwardsPath, func(n string) bool {
			return strings.HasPrefix(n, ForwardPrefix) || strings.HasPrefix(n, PolicyPrefix)
		})
		if err != nil {
			return nil, err
		}
		for _, f := range fw {
			if n, ok := strings.CutPrefix(f.Name, PolicyPrefix); ok {
				f.Name = n
				st.Policies = append(st.Policies, f)
			} else {
				f.Name = strings.TrimPrefix(f.Name, ForwardPrefix)
				st.Forwards = append(st.Forwards, f)
			}
		}
	}
	if g.devicesPath != "" {
		dev, err := g.listYAML(ctx, g.devicesPath, func(string) bool { return true })
		if err != nil {
			return nil, err
		}
		st.Devices = append([]AppFile{}, dev...)
	}
	// Single files the console edits: nil if not set up; no SHA if the file
	// isn't written yet.
	for _, one := range []struct {
		path string
		to   **AppFile
	}{{g.dnsFile, &st.DNS}, {g.upgradesFile, &st.Upgrades}} {
		if one.path == "" {
			continue
		}
		f := &AppFile{Name: path.Base(one.path), Path: one.path}
		c, err := g.file(ctx, one.path, g.branch)
		var ge *ghError
		switch {
		case err == nil:
			f.SHA, f.Content = c.SHA, c.Content
		case errors.As(err, &ge) && ge.Status == 404:
		default:
			return nil, fmt.Errorf("%s: %w", one.path, err)
		}
		*one.to = f
	}
	var list []ghContent
	err := g.do(ctx, "GET", g.repoPath("/contents/%s?ref=%s", escapePath(g.appsPath), url.QueryEscape(g.branch)), nil, &list)
	var ge *ghError
	if err != nil && !(errors.As(err, &ge) && ge.Status == 404) { // no apps/ yet is fine
		return nil, err
	}
	var (
		wg sync.WaitGroup
		mu sync.Mutex
	)
	for _, c := range list {
		if c.Type != "file" || !(strings.HasSuffix(c.Name, ".yaml") || strings.HasSuffix(c.Name, ".yml")) {
			continue
		}
		wg.Add(1)
		go func(c ghContent) {
			defer wg.Done()
			f, err := g.file(ctx, c.Path, g.branch)
			if err != nil {
				return
			}
			mu.Lock()
			st.Apps = append(st.Apps, AppFile{
				Name: strings.TrimSuffix(strings.TrimSuffix(c.Name, ".yaml"), ".yml"),
				Path: c.Path, SHA: c.SHA, Content: f.Content,
			})
			mu.Unlock()
		}(c)
	}

	var pulls []struct {
		Number    int       `json:"number"`
		Title     string    `json:"title"`
		HTMLURL   string    `json:"html_url"`
		CreatedAt time.Time `json:"created_at"`
		User      struct {
			Login string `json:"login"`
		} `json:"user"`
		Head struct {
			Ref string `json:"ref"`
			SHA string `json:"sha"`
		} `json:"head"`
	}
	if err := g.do(ctx, "GET", g.repoPath("/pulls?state=open&per_page=50&base=%s", url.QueryEscape(g.branch)), nil, &pulls); err != nil {
		wg.Wait()
		return nil, err
	}
	for _, pr := range pulls {
		if !strings.HasPrefix(pr.Head.Ref, BranchPrefix) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			p := Proposal{
				Number: pr.Number, Title: pr.Title, URL: pr.HTMLURL, Branch: pr.Head.Ref,
				Author: pr.User.Login, Created: pr.CreatedAt, Changes: []FileChange{},
			}
			var files []struct {
				Filename string `json:"filename"`
				Status   string `json:"status"`
			}
			if err := g.do(ctx, "GET", g.repoPath("/pulls/%d/files?per_page=100", pr.Number), nil, &files); err == nil {
				for _, f := range files {
					fc := FileChange{Path: f.Filename, Delete: f.Status == "removed"}
					if !fc.Delete && (strings.HasPrefix(f.Filename, g.appsPath+"/") || g.forwardsPath != "" && strings.HasPrefix(f.Filename, g.forwardsPath+"/") || g.dnsFile != "" && f.Filename == g.dnsFile || g.upgradesFile != "" && f.Filename == g.upgradesFile || g.devicesPath != "" && strings.HasPrefix(f.Filename, g.devicesPath+"/")) {
						if c, err := g.file(ctx, f.Filename, pr.Head.SHA); err == nil {
							fc.Content = c.Content
						}
					}
					p.Changes = append(p.Changes, fc)
				}
			}
			var status struct {
				State      string `json:"state"`
				TotalCount int    `json:"total_count"`
			}
			if err := g.do(ctx, "GET", g.repoPath("/commits/%s/status", pr.Head.SHA), nil, &status); err == nil && status.TotalCount > 0 {
				p.Checks = status.State
			}
			mu.Lock()
			st.Proposals = append(st.Proposals, p)
			mu.Unlock()
		}()
	}
	wg.Wait()
	sort.Slice(st.Apps, func(i, j int) bool { return st.Apps[i].Name < st.Apps[j].Name })
	sort.Slice(st.Proposals, func(i, j int) bool { return st.Proposals[i].Number > st.Proposals[j].Number })
	return st, nil
}

// Propose commits every change to a new branch in one commit (git data API)
// and opens a pull request against the base branch.
func (g *GitHub) Propose(ctx context.Context, req ProposeRequest, user string) (*ProposeResult, error) {
	if !g.Writable() {
		return nil, errors.New("no GitHub credentials configured: the console is read-only")
	}
	var ref struct {
		Object struct {
			SHA string `json:"sha"`
		} `json:"object"`
	}
	if err := g.do(ctx, "GET", g.repoPath("/git/ref/heads/%s", escapePath(g.branch)), nil, &ref); err != nil {
		return nil, fmt.Errorf("base branch %s: %w", g.branch, err)
	}
	var base struct {
		Tree struct {
			SHA string `json:"sha"`
		} `json:"tree"`
	}
	if err := g.do(ctx, "GET", g.repoPath("/git/commits/%s", ref.Object.SHA), nil, &base); err != nil {
		return nil, err
	}

	// One tree entry per change; "sha": null deletes the path.
	var tree []map[string]any
	for _, c := range req.Changes {
		e := map[string]any{"path": c.Path, "mode": "100644", "type": "blob"}
		if c.Delete {
			e["sha"] = nil
		} else {
			e["content"] = c.Content
		}
		tree = append(tree, e)
	}
	var newTree struct {
		SHA string `json:"sha"`
	}
	if err := g.do(ctx, "POST", g.repoPath("/git/trees"), map[string]any{"base_tree": base.Tree.SHA, "tree": tree}, &newTree); err != nil {
		return nil, fmt.Errorf("tree: %w", err)
	}
	msg := req.Title
	if user != "" {
		msg += "\n\nRequested by " + user + " through balsa console."
	}
	var commit struct {
		SHA string `json:"sha"`
	}
	if err := g.do(ctx, "POST", g.repoPath("/git/commits"), map[string]any{
		"message": msg, "tree": newTree.SHA, "parents": []string{ref.Object.SHA},
	}, &commit); err != nil {
		return nil, fmt.Errorf("commit: %w", err)
	}
	branch := BranchPrefix + slug(req.Title) + "-" + time.Now().UTC().Format("20060102-150405")
	if err := g.do(ctx, "POST", g.repoPath("/git/refs"), map[string]any{
		"ref": "refs/heads/" + branch, "sha": commit.SHA,
	}, nil); err != nil {
		return nil, fmt.Errorf("branch: %w", err)
	}
	prBody := req.Body
	if user != "" {
		prBody += "\n\nRequested by **" + user + "**."
	}
	prBody += "\n\n---\nStaged by balsa console. Merge to deploy: Argo CD picks it up on its next sync."
	var pr struct {
		Number  int    `json:"number"`
		HTMLURL string `json:"html_url"`
	}
	if err := g.do(ctx, "POST", g.repoPath("/pulls"), map[string]any{
		"title": req.Title, "head": branch, "base": g.branch, "body": strings.TrimSpace(prBody),
	}, &pr); err != nil {
		return nil, fmt.Errorf("pull request: %w", err)
	}
	g.invalidate()
	return &ProposeResult{Number: pr.Number, URL: pr.HTMLURL, Branch: branch}, nil
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

func slug(s string) string {
	s = strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(s), "-"), "-")
	if len(s) > 40 {
		s = strings.Trim(s[:40], "-")
	}
	if s == "" {
		s = "change"
	}
	return s
}

var dnsLabel = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)

func decodeB64(s string) ([]byte, error) {
	return base64.StdEncoding.DecodeString(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, s))
}
