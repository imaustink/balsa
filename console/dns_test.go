package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeDNS answers A queries over UDP from a table: a name to its addresses.
// Names not in it are NXDOMAIN; everything else (AAAA, CNAME) gets no answer.
func fakeDNS(t *testing.T, table map[string][]string) string {
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pc.Close() })
	go func() {
		buf := make([]byte, 512)
		for {
			n, addr, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			q := buf[:n]
			// The question: labels from byte 12, then type and class.
			var labels []string
			i := 12
			for i < len(q) && q[i] != 0 {
				l := int(q[i])
				labels = append(labels, string(q[i+1:i+1+l]))
				i += 1 + l
			}
			qend := i + 5
			name := strings.ToLower(strings.Join(labels, "."))
			qtype := binary.BigEndian.Uint16(q[i+1:])
			addrs, known := table[name]
			resp := append([]byte{}, q[:qend]...)
			resp[2] = 0x81 // response, recursion desired
			resp[3] = 0x80 // recursion available, NOERROR
			if !known {
				resp[3] |= 3 // NXDOMAIN
			}
			var answers int
			if known && qtype == 1 {
				for _, a := range addrs {
					ip := net.ParseIP(a).To4()
					resp = append(resp, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4)
					resp = append(resp, ip...)
					answers++
				}
			}
			binary.BigEndian.PutUint16(resp[6:], uint16(answers))
			binary.BigEndian.PutUint16(resp[8:], 0)
			binary.BigEndian.PutUint16(resp[10:], 0)
			pc.WriteTo(resp, addr)
		}
	}()
	return pc.LocalAddr().String()
}

func TestNetResolver(t *testing.T) {
	lan := fakeDNS(t, map[string][]string{"grafana.example.com": {"192.0.2.200"}, "nas.home.arpa": {"192.0.2.30"}})
	pub := fakeDNS(t, map[string][]string{"grafana.example.com": {"198.51.100.7"}})
	r := newNetResolver(lan, pub)
	out := r.Resolve(context.Background(), []string{"grafana.example.com", "nas.home.arpa"})
	g := out.Answers[0]
	if len(g.LAN.Addrs) != 1 || g.LAN.Addrs[0] != "192.0.2.200" || g.Public == nil || g.Public.Addrs[0] != "198.51.100.7" {
		t.Errorf("grafana: lan %+v, public %+v", g.LAN, g.Public)
	}
	n := out.Answers[1]
	if n.LAN.Addrs[0] != "192.0.2.30" || !n.Public.NX {
		t.Errorf("nas: lan %+v, public %+v", n.LAN, n.Public)
	}

	// Nobody there: an error, not "no such name".
	dead := newNetResolver("127.0.0.1:1", "")
	if a := dead.Resolve(context.Background(), []string{"x.example.com"}).Answers[0]; a.LAN.Err == "" || a.LAN.NX || a.Public != nil {
		t.Errorf("unreachable server: %+v", a)
	}
}

func TestHandleDNS(t *testing.T) {
	s := &server{dns: newDemo()}
	get := func(q string) (int, DNSAnswers, string) {
		rec := httptest.NewRecorder()
		s.handleDNS(rec, httptest.NewRequest("GET", "/api/dns?"+q, nil))
		var out DNSAnswers
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out, rec.Body.String()
	}
	if code, out, body := get("name=NAS.home.arpa.&name=nas.home.arpa"); code != 200 || len(out.Answers) != 1 || out.Answers[0].Name != "nas.home.arpa" {
		t.Errorf("lookup: %d %s", code, body)
	}
	if code, _, _ := get("name=bad%20name"); code != 400 {
		t.Errorf("bad name: %d", code)
	}
	if code, _, _ := get("name=" + strings.Repeat("a.", 140) + "b"); code != 400 {
		t.Errorf("long name: %d", code)
	}
	s.dns = nil
	if code, _, _ := get("name=a.b"); code != 404 {
		t.Errorf("no resolver: %d", code)
	}
}
