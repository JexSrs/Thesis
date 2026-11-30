package main

import (
	"context"
	"os"
	"reflect"
	"runtime"
	"sync"
	"time"

	"github.com/kardianos/service"

	"bridge/internal/apisocket"
	"bridge/internal/bridgesrv"
	"bridge/internal/config"
	"bridge/internal/heartbeat"
	"bridge/internal/httpx"
	"bridge/internal/logx"
	"bridge/internal/platform"
	"bridge/internal/watch"
)

// systemdScript is kardianos's unit with RestartSec=5 in place of its fixed
// 120, so a service that dies is back within seconds.
const systemdScript = `[Unit]
Description={{.Description}}
ConditionFileIsExecutable={{.Path|cmdEscape}}
{{range $i, $dep := .Dependencies}}
{{$dep}} {{end}}

[Service]
StartLimitInterval=5
StartLimitBurst=10
ExecStart={{.Path|cmdEscape}}{{range .Arguments}} {{.|cmd}}{{end}}
{{if .ChRoot}}RootDirectory={{.ChRoot|cmd}}{{end}}
{{if .WorkingDirectory}}WorkingDirectory={{.WorkingDirectory|cmdEscape}}{{end}}
{{if .UserName}}User={{.UserName}}{{end}}
{{if .ReloadSignal}}ExecReload=/bin/kill -{{.ReloadSignal}} "$MAINPID"{{end}}
{{if .PIDFile}}PIDFile={{.PIDFile|cmd}}{{end}}
{{if and .LogOutput .HasOutputFileSupport -}}
StandardOutput=file:{{.LogDirectory}}/{{.Name}}.out
StandardError=file:{{.LogDirectory}}/{{.Name}}.err
{{- end}}
{{if gt .LimitNOFILE -1 }}LimitNOFILE={{.LimitNOFILE}}{{end}}
{{if .Restart}}Restart={{.Restart}}{{end}}
{{if .SuccessExitStatus}}SuccessExitStatus={{.SuccessExitStatus}}{{end}}
RestartSec=5
EnvironmentFile=-/etc/sysconfig/{{.Name}}

{{range $k, $v := .EnvVars -}}
Environment={{$k}}={{$v}}
{{end -}}

[Install]
WantedBy=multi-user.target
`

var svcConfig = &service.Config{
	Name:        "bridge",
	DisplayName: "Curify Bridge",
	Description: "Connects this computer to Curify: syncs its folders to Files and serves their files on the local network.",
	// The installed program, whichever copy registers the service.
	Executable: config.InstalledBinary(),
	// The bare binary opens the setup UI, so the service manager must invoke
	// an explicit subcommand. Embedded into the launchd plist / systemd
	// ExecStart / Windows SCM at install time.
	Arguments: []string{"service"},
	// Auto-restart if the process dies unexpectedly (killed from Task Manager /
	// Activity Monitor / `kill`); an intentional stop (uninstall, reinstall,
	// `sc stop`, Stop()) does NOT restart.
	//
	// Keys are bare strings, not service.* constants: those constants live in
	// kardianos's per-platform files and wouldn't compile on the other GOOS.
	// An unrecognized key is ignored by that platform's service manager.
	Option: service.KeyValue{
		// Windows SCM recovery action; without it a killed service stays down.
		"OnFailure":              "restart",
		"OnFailureDelayDuration": "5s",
		// launchd/systemd restart on exit by default; set explicitly so the
		// intent survives a library default change.
		"KeepAlive":     true,
		"Restart":       "always",
		"SystemdScript": systemdScript,
	},
}

type program struct {
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

func (p *program) Start(s service.Service) error {
	logx.Info("bridge", "service Start() invoked")
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	go p.runForever(ctx)
	return nil
}

func (p *program) Stop(s service.Service) error {
	logx.Info("bridge", "service Stop() invoked; cancelling context")
	if p.cancel != nil {
		p.cancel()
	}
	p.wg.Wait()
	logx.Ok("bridge", "shutdown complete")
	return nil
}

// run starts fn in a goroutine Stop waits for.
func (p *program) run(fn func()) {
	p.wg.Add(1)
	go func() {
		defer p.wg.Done()
		fn()
	}()
}

func (p *program) runForever(ctx context.Context) {
	logx.Info("bridge", "Bridge starting (pid=%d, goos=%s, goarch=%s)", os.Getpid(), runtime.GOOS, runtime.GOARCH)

	// 022 umask so folders a move creates under a synced folder land 0755 —
	// root-owned but clinic-readable, not locked down by an inherited umask.
	platform.Current().SetServiceUmask()
	if config.Dir() == config.InstallDir() {
		if err := platform.Current().HardenDir(config.InstallDir()); err != nil {
			logx.Warn("bridge", "could not keep other users out of %s: %v", config.InstallDir(), err)
		}
	}

	cfg, ok := waitForPairing(ctx)
	if !ok {
		return
	}
	logx.Ok("config", "loaded from %s", config.Path())
	// A bridge paired before it had a port serves nothing on the network.
	if cfg.BridgePort == 0 {
		if err := ensurePort(&cfg); err == nil {
			if serr := config.Save(cfg); serr != nil {
				logx.Warn("config", "could not keep its port: %v", serr)
			}
		}
	}
	logx.Info("config", "bridgeID=%s api=%s bridgeAddr=%s folders=%d version=%s",
		cfg.BridgeID, cfg.APIBaseURL, cfg.BridgeAddr(), len(cfg.Folders), cfg.Version)
	if cfg.ClientID == "" || cfg.ClientSecret == "" {
		logx.Warn("bridge", "no client credentials in config; sync & heartbeat will be rejected (HTTP 401) — re-run `bridge pair <code>`")
	}

	// The config as it is on disk: folders added, renamed or removed with
	// `bridge folder` or the dashboard apply within seconds, without a restart.
	live := config.NewLive(cfg)
	live.OnChange(func(old, next config.Config) {
		if !reflect.DeepEqual(old.Folders, next.Folders) {
			watch.Nudge()
			heartbeat.Nudge()
		}
	})
	p.run(func() { live.Run(ctx) })

	logx.Info("bridge", "starting the sync loop (interval=%s) and the heartbeat (every %s)", cfg.ScanInterval(), heartbeat.Interval)
	p.run(func() { p.syncLoop(ctx, live) })
	p.run(func() { p.heartbeatLoop(ctx, live) })

	// The socket the API sends its move, rename and delete commands on.
	if cfg.OrganizationID != "" {
		logx.Info("bridge", "starting the API socket")
		p.run(func() { apisocket.Run(ctx, live) })
	} else {
		logx.Warn("bridge", "API socket disabled: organization_id missing; re-run `bridge pair <code>` to populate it — changes made in the portal can't reach this bridge until then")
	}

	if cfg.BridgeAddr() != "" {
		logx.Info("bridge", "starting HTTP API supervisor on %s", cfg.BridgeAddr())
		p.run(func() {
			// Supervise relaunches Serve when TLS state flips (cert appears,
			// disappears, or rotates fingerprint). It's the only long-lived
			// listener and is wg-tracked so Stop() drains in-flight transfers
			// via http.Server.Shutdown.
			if serr := bridgesrv.Supervise(ctx, cfg); serr != nil && ctx.Err() == nil {
				logx.Error("bridgesrv", "supervisor exited unexpectedly: %v", serr)
			}
		})
	} else {
		logx.Warn("bridge", "no bridge port configured; HTTP API disabled (run `bridge configure --bridge-port <n>`)")
	}

	// Block until shutdown. Everything owns its lifecycle via the shared ctx;
	// Stop() cancels them, then wg.Wait() blocks for clean exit.
	<-ctx.Done()
}

// waitForPairing is the config once the bridge is paired, read again every
// few seconds until then: a service installed before pairing starts working
// the moment it is paired. false when ctx ends first.
func waitForPairing(ctx context.Context) (config.Config, bool) {
	warned := false
	for {
		cfg, err := config.Load()
		if err == nil && cfg.BridgeID != "" {
			return cfg, true
		}
		if !warned {
			if err != nil {
				logx.Info("config", "no settings yet (%v); waiting for the bridge to be paired", err)
			} else {
				logx.Info("config", "not paired yet; waiting for `bridge pair <code>` or the dashboard")
			}
			warned = true
		}
		select {
		case <-ctx.Done():
			return cfg, false
		case <-time.After(5 * time.Second):
		}
	}
}

// syncLoop scans the folders and syncs the difference every ScanInterval, or
// at once when nudged (a command changed something, a folder was added). With
// no folder, it waits.
func (p *program) syncLoop(ctx context.Context, live *config.Live) {
	syncURL := httpx.NormalizeURL(live.Get().APIBaseURL, "/bridges/sync")
	client := httpx.Client(30 * time.Second)
	logx.Ok("bridge", "sync loop started (%s)", syncURL)

	for {
		cfg := live.Get()
		if len(cfg.Folders) == 0 {
			heartbeat.SetSyncResult(nil)
		} else {
			files, skipped, _ := watch.LastScan()
			err := watch.ScanOnce(ctx, cfg, client, syncURL)
			nowFiles, nowSkipped, _ := watch.LastScan()
			if heartbeat.SetSyncResult(err) || files != nowFiles || skipped != nowSkipped {
				heartbeat.Nudge()
			}
		}

		select {
		case <-ctx.Done():
			logx.Info("bridge", "sync loop stopping (ctx cancelled)")
			return
		case <-time.After(cfg.ScanInterval()):
		case <-watch.Nudged():
		}
	}
}

// heartbeatLoop tells Curify how the bridge stands every heartbeat.Interval,
// or at once when nudged (a folder changed, a sync ended differently).
func (p *program) heartbeatLoop(ctx context.Context, live *config.Live) {
	url := httpx.NormalizeURL(live.Get().APIBaseURL, "/bridges/heartbeat")
	client := httpx.Client(10 * time.Second)
	for {
		cfg := live.Get()
		heartbeat.Send(ctx, cfg, client, url, heartbeat.SyncResult())
		select {
		case <-ctx.Done():
			return
		case <-time.After(heartbeat.Interval):
		case <-heartbeat.Nudged():
		}
	}
}

// runServiceProcess is the service-manager entrypoint: runs the kardianos
// service loop (program.Start/Stop). Invoked by the hidden `service`
// subcommand, and by the no-arg fallback for older installs.
func runServiceProcess() error {
	// Service stdout is discarded (macOS) or uncaptured (Windows), so tee logs
	// to a rotating file the `logs` command can tail. Best effort: a
	// permissions failure must not stop the service. Load honors a configured
	// log-dir (Defaults on error).
	svcCfg, _ := config.Load()
	if err := logx.EnableFileLogging(svcCfg.LogFile()); err != nil {
		logx.Warn("bridge", "file logging disabled (%v); logs go to stdout only", err)
	}
	s, err := service.New(&program{}, svcConfig)
	if err != nil {
		return err
	}
	return s.Run()
}
