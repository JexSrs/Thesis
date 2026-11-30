package apisocket

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"bridge/internal/config"
)

// stub is a Socket.IO server as far as the bridge needs one: it opens the
// Engine.IO session, takes the namespace CONNECT, then hands the connection to
// the test.
func stub(t *testing.T, refuse bool, then func(ctx context.Context, ws *websocket.Conn)) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-device-type") != "bridge" || r.Header.Get("Authorization") != "id:secret" {
			http.Error(w, "missing headers", http.StatusBadRequest)
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		ctx := r.Context()
		_ = ws.Write(ctx, websocket.MessageText, []byte(`0{"sid":"e","pingInterval":25000,"pingTimeout":20000}`))
		if _, msg, err := ws.Read(ctx); err != nil || string(msg) != "40/bridges," {
			t.Errorf("connect = %q, %v", msg, err)
			return
		}
		if refuse {
			_ = ws.Write(ctx, websocket.MessageText, []byte(`44/bridges,{"message":"unauthorized"}`))
			return
		}
		_ = ws.Write(ctx, websocket.MessageText, []byte(`40/bridges,{"sid":"n"}`))
		then(ctx, ws)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func paired(url string) config.Config {
	cfg := config.Defaults()
	cfg.APIBaseURL, cfg.BridgeID, cfg.OrganizationID, cfg.ClientID, cfg.ClientSecret = url, "b", "o", "id", "secret"
	return cfg
}

// await reads until a message starts with prefix.
func await(t *testing.T, ctx context.Context, ws *websocket.Conn, prefix string) string {
	t.Helper()
	rctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	for {
		_, msg, err := ws.Read(rctx)
		if err != nil {
			t.Errorf("waiting for %q: %v", prefix, err)
			return ""
		}
		if strings.HasPrefix(string(msg), prefix) {
			return string(msg)
		}
	}
}

func TestRefusedCredentials(t *testing.T) {
	url := stub(t, true, nil)
	err := serveConn(context.Background(), paired(url))
	if !errors.Is(err, errRefused) {
		t.Fatalf("serveConn = %v, want errRefused", err)
	}
}

// A command from the API is carried out on disk and acknowledged with the
// outcome of each item; a ping meanwhile is answered with a pong.
func TestCommandThroughTheSocket(t *testing.T) {
	dir := t.TempDir()
	config.SetPath(filepath.Join(dir, "config.json"))
	t.Cleanup(func() { config.SetPath("") })
	root := filepath.Join(dir, "data")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("a"), 0o644); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	url := stub(t, false, func(ctx context.Context, ws *websocket.Conn) {
		defer close(done)
		await(t, ctx, ws, `42/bridges,["health"`)

		_ = ws.Write(ctx, websocket.MessageText, []byte("2"))
		if got := await(t, ctx, ws, "3"); got != "3" {
			t.Errorf("pong = %q", got)
		}

		_ = ws.Write(ctx, websocket.MessageText, []byte(`42/bridges,7["command",{"id":"c1","type":"move","moves":[{"from":"/Data/a.txt","to":"/Data/b.txt"}]}]`))
		if got := await(t, ctx, ws, "43/bridges,7"); got != `43/bridges,7[{"items":[{"path":"/Data/a.txt","ok":true}]}]` {
			t.Errorf("move answer = %s", got)
		}

		_ = ws.Write(ctx, websocket.MessageText, []byte(`42/bridges,8["command",{"id":"c2","type":"delete","paths":["/Data/missing.txt"]}]`))
		if got := await(t, ctx, ws, "43/bridges,8"); !strings.Contains(got, `"error":"not_found"`) {
			t.Errorf("delete answer = %s", got)
		}
	})

	cfg := paired(url)
	cfg.Folders = []config.Folder{{ID: "f1", Name: "Data", Path: root}}
	if err := config.Save(cfg); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	errc := make(chan error, 1)
	go func() { errc <- serveConn(ctx, cfg) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the exchange didn't finish")
	}
	cancel()
	<-errc

	if _, err := os.Stat(filepath.Join(root, "b.txt")); err != nil {
		t.Errorf("the file wasn't moved: %v", err)
	}
}
