package forkruntime

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// folder makes a runtime folder holding the named files.
func folder(t *testing.T, names ...string) string {
	t.Helper()
	dir := t.TempDir()
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestPickReadsWhatTheFolderHolds(t *testing.T) {
	for name, tc := range map[string]struct {
		files []string
		want  Runtime
	}{
		"nothing is Node, the file the launcher always asked for": {nil, Node},
		"node.exe is Node": {[]string{"node.exe"}, Node},
		"bun.exe is Bun":   {[]string{"bun.exe"}, Bun},
		"both is Bun, never a stale node.exe over it":  {[]string{"node.exe", "bun.exe"}, Bun},
		"anything else in the folder is not a runtime": {[]string{"deno.exe", "node.txt"}, Node},
	} {
		t.Run(name, func(t *testing.T) {
			dir := folder(t, tc.files...)
			if got := Pick(dir); got != tc.want {
				t.Fatalf("Pick = %v, want %v", got, tc.want)
			}
			if got, want := Path(dir), filepath.Join(dir, tc.want.Exe); got != want {
				t.Fatalf("Path = %q, want %q", got, want)
			}
		})
	}
}

func TestPickIgnoresADirectoryNamedLikeARuntime(t *testing.T) {
	dir := folder(t, "node.exe")
	if err := os.Mkdir(filepath.Join(dir, "bun.exe"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := Pick(dir); got != Node {
		t.Fatalf("a folder called bun.exe is not Bun: %v", got)
	}
}

func TestFromExe(t *testing.T) {
	for exe, want := range map[string]Runtime{
		filepath.Join("x", "runtime", "node.exe"): Node,
		filepath.Join("x", "runtime", "bun.exe"):  Bun,
		filepath.Join("x", "runtime", "BUN.EXE"):  Bun,
		"node.exe":                                Node,
		"":                                        Node,
	} {
		if got := FromExe(exe); got != want {
			t.Errorf("FromExe(%q) = %v, want %v", exe, got, want)
		}
	}
}

func TestDiffers(t *testing.T) {
	for name, tc := range map[string]struct {
		payload, installed []string
		want               bool
	}{
		"Node over Node is not a runtime change (the Node-only path as before)": {[]string{"node.exe"}, []string{"node.exe"}, false},
		"Node over nothing installed is not one either":                         {[]string{"node.exe"}, nil, false},
		"a bundle without a runtime installs none":                              {nil, []string{"bun.exe"}, false},
		"Bun over Node (upgrade to Bun)":                                        {[]string{"bun.exe"}, []string{"node.exe"}, true},
		"Node over Bun (the way back)":                                          {[]string{"node.exe"}, []string{"bun.exe"}, true},
		"Bun over Bun":                                                          {[]string{"bun.exe"}, []string{"bun.exe"}, false},
		"Bun over nothing":                                                      {[]string{"bun.exe"}, nil, true},
		"Bun over a leftover that holds both":                                   {[]string{"bun.exe"}, []string{"node.exe", "bun.exe"}, true},
		"Node over a leftover that holds both":                                  {[]string{"node.exe"}, []string{"node.exe", "bun.exe"}, true},
		"both over both":                                                        {[]string{"node.exe", "bun.exe"}, []string{"node.exe", "bun.exe"}, false},
	} {
		t.Run(name, func(t *testing.T) {
			if got := Differs(folder(t, tc.payload...), folder(t, tc.installed...)); got != tc.want {
				t.Fatalf("Differs = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestArgsNodeIsTheCommandLineItAlwaysWas(t *testing.T) {
	got := Node.Args(`C:\app\server\cli.mjs`, "serve")
	if want := []string{`C:\app\server\cli.mjs`, "serve"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Node args = %q, want %q", got, want)
	}
}

func TestArgsBunLoadsNoEnvFile(t *testing.T) {
	got := Bun.Args(`C:\app\server\cli.mjs`, "serve")
	if want := []string{"--no-env-file", `C:\app\server\cli.mjs`, "serve"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Bun args = %q, want %q", got, want)
	}
}

func TestEnvNodeIsUntouched(t *testing.T) {
	env := []string{"A=1", "KINBOT_RUNTIME=bun", "B=2"}
	if got := Node.Env(env); !reflect.DeepEqual(got, env) {
		t.Fatalf("Node env changed: %q", got)
	}
}

func TestEnvBunSetsTheRuntimeOverAnInheritedOne(t *testing.T) {
	env := []string{"A=1", "kinbot_runtime=node", "KINBOT_RUNTIME=node", "B=2"}
	got := Bun.Env(env)
	if want := []string{"A=1", "B=2", "KINBOT_RUNTIME=bun"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Bun env = %q, want %q", got, want)
	}
	if env[1] != "kinbot_runtime=node" || len(env) != 4 {
		t.Fatalf("the caller's slice was modified: %q", env)
	}
	if got := Bun.Env(nil); !reflect.DeepEqual(got, []string{"KINBOT_RUNTIME=bun"}) {
		t.Fatalf("Bun env from nothing = %q", got)
	}
}

func TestMissingNodeKeepsTheMessageItAlwaysHad(t *testing.T) {
	want := "Threebot needs its bundled Node runtime; runtime\\node.exe is missing.\n\nRe-download the Threebot bundle."
	if got := Node.Missing(); got != want {
		t.Fatalf("Node.Missing() = %q, want %q", got, want)
	}
	if got, want := Bun.Missing(), "Threebot needs its bundled Bun runtime; runtime\\bun.exe is missing.\n\nRe-download the Threebot bundle."; got != want {
		t.Fatalf("Bun.Missing() = %q, want %q", got, want)
	}
}

func TestIsGatewayOnlyTrustsTheInstallsRuntime(t *testing.T) {
	const dir = `C:\Users\me\AppData\Local\Programs\Threebot\runtime`
	for name, tc := range map[string]struct {
		image string
		want  bool
	}{
		"the installed node.exe":                      {dir + `\node.exe`, true},
		"the installed bun.exe":                       {dir + `\bun.exe`, true},
		"case does not matter on Windows":             {`c:\users\ME\appdata\local\programs\threebot\RUNTIME\Bun.EXE`, true},
		"the long-path prefix Windows can report":     {`\\?\` + dir + `\node.exe`, true},
		"a reused pid running something else":         {`C:\Windows\System32\notepad.exe`, false},
		"a node.exe from somewhere else":              {`C:\Program Files\nodejs\node.exe`, false},
		"another program in the runtime folder":       {dir + `\npm.exe`, false},
		"a runtime nested below the folder":           {dir + `\sub\node.exe`, false},
		"a sibling folder sharing the prefix":         {dir + `-old\node.exe`, false},
		"no image: the process is gone or unreadable": {"", false},
	} {
		t.Run(name, func(t *testing.T) {
			if got := IsGateway(tc.image, dir); got != tc.want {
				t.Fatalf("IsGateway(%q) = %v, want %v", tc.image, got, tc.want)
			}
		})
	}
}
