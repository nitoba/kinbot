// Package forkruntime decides which runtime the Windows launcher starts the gateway with
// (docs/design/BUN.md, slice 6). The launcher never takes a setting for it: it looks at what the
// bundle carries, so the runtime that ships is the runtime that runs. A bundle built as before has
// runtime\node.exe and behaves exactly as before; a bundle built with `-Runtime bun` has
// runtime\bun.exe instead.
//
// The package is pure (no Windows calls), so its tests run on any OS.
package forkruntime

import (
	"os"
	"path/filepath"
	"strings"
)

// EnvName is the variable server/fork-runtime.mts reads to pick the runtime for what it writes to
// disk (the service .cmd, the Antigravity bridge) and for the processes it starts.
const EnvName = "KINBOT_RUNTIME"

// Runtime is one runtime a bundle can carry.
type Runtime struct {
	Name  string // the KINBOT_RUNTIME value
	Label string // how messages name it
	Exe   string // the file in the bundle's runtime folder
}

var (
	Node = Runtime{Name: "node", Label: "Node", Exe: "node.exe"}
	Bun  = Runtime{Name: "bun", Label: "Bun", Exe: "bun.exe"}
)

// precedence is the order a folder holding more than one runtime is read in: Bun first. A folder
// that has both is a leftover (an upgrade that overlaid instead of replacing), and what the newer
// bundle brought must win over what it was meant to replace.
var precedence = []Runtime{Bun, Node}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// Present lists the runtimes whose executable is in dir, Bun first.
func Present(dir string) []Runtime {
	var found []Runtime
	for _, runtime := range precedence {
		if isFile(filepath.Join(dir, runtime.Exe)) {
			found = append(found, runtime)
		}
	}
	return found
}

// Pick is the runtime dir runs: the first of Present, and Node when there is none, so a bundle
// without a runtime still reports the file it has always asked for.
func Pick(dir string) Runtime {
	if found := Present(dir); len(found) > 0 {
		return found[0]
	}
	return Node
}

// Path is the executable Pick chose, inside dir.
func Path(dir string) string {
	return filepath.Join(dir, Pick(dir).Exe)
}

// FromExe is the runtime a path to an executable is: bun.exe is Bun, anything else Node.
func FromExe(exe string) Runtime {
	if strings.EqualFold(filepath.Base(exe), Bun.Exe) {
		return Bun
	}
	return Node
}

// Differs reports whether installing the bundle's runtime folder must replace the installed one
// although the app version is the same: the two do not hold the same runtimes and one of them is
// Bun. A bundle with no runtime folder never differs (there is nothing to install), and a Node
// bundle over a Node install never differs, which keeps the Node-only path exactly as it was.
func Differs(payloadDir, installedDir string) bool {
	payload, installed := Present(payloadDir), Present(installedDir)
	if len(payload) == 0 {
		return false
	}
	if len(payload) != len(installed) {
		return hasBun(payload) || hasBun(installed)
	}
	for i := range payload {
		if payload[i] != installed[i] {
			return true
		}
	}
	return false
}

func hasBun(runtimes []Runtime) bool {
	for _, runtime := range runtimes {
		if runtime == Bun {
			return true
		}
	}
	return false
}

// Args is the argument list after the executable: the CLI and what it is asked to do. Bun gets
// --no-env-file, as the service and the profile child do (server/fork-runtime.mts, runtimeArgs):
// without it Bun also loads .env, .env.local and .env.<NODE_ENV> from the working directory, which
// Node never did and the CLI replaces by reading THREEBOT_HOME/.env itself.
func (r Runtime) Args(cli string, command ...string) []string {
	args := []string{}
	if r == Bun {
		args = append(args, "--no-env-file")
	}
	args = append(args, cli)
	return append(args, command...)
}

// Env is the gateway's environment for this runtime. Node's is the one it was given. Bun's says
// KINBOT_RUNTIME=bun, replacing any inherited value, so what the gateway writes and starts (the
// service .cmd, the updater, the Antigravity bridge) stays on the runtime that is running it.
func (r Runtime) Env(env []string) []string {
	if r != Bun {
		return env
	}
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if key, _, found := strings.Cut(entry, "="); found && strings.EqualFold(key, EnvName) {
			continue
		}
		out = append(out, entry)
	}
	return append(out, EnvName+"="+r.Name)
}

// Missing is the message for a bundle whose runtime executable is gone.
func (r Runtime) Missing() string {
	return "Threebot needs its bundled " + r.Label + " runtime; runtime\\" + r.Exe + " is missing.\n\nRe-download the Threebot bundle."
}

// IsGateway reports whether image, the full path Windows reports for the process gateway.pid names,
// is a runtime from runtimeDir: node.exe or bun.exe directly inside it. Anything else means the pid
// is stale and Windows reused it, so the launcher must not taskkill that process tree. Windows paths
// ignore case, and the comparison is textual so it reads the same on any OS. An empty image (the
// process is gone, or Windows would not say) is never the gateway.
func IsGateway(image, runtimeDir string) bool {
	clean := func(p string) string {
		p = strings.ToLower(strings.ReplaceAll(p, "/", `\`))
		p = strings.TrimPrefix(p, `\\?\`)
		return strings.TrimRight(p, `\`)
	}
	dir, exe := clean(runtimeDir), clean(image)
	if image == "" || dir == "" {
		return false
	}
	rest, found := strings.CutPrefix(exe, dir+`\`)
	if !found {
		return false
	}
	for _, runtime := range precedence {
		if rest == strings.ToLower(runtime.Exe) {
			return true
		}
	}
	return false
}
