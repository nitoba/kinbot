package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"kinbot/launcher/bundleruntime"
)

// A bundle (or an installed copy) with an app of the given version and the named runtime exes.
func writeBundle(t *testing.T, dir, version string, exes ...string) {
	t.Helper()
	writeApp(t, filepath.Join(dir, "app"), version)
	for _, exe := range exes {
		file := filepath.Join(dir, "runtime", exe)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(exe+" of "+version), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// runtimeExes is what the runtime folder of a bundle or install holds.
func runtimeExes(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(dir, "runtime"))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func sameNames(got []string, want ...string) bool {
	return strings.Join(got, ",") == strings.Join(want, ",")
}

// A pid file only a stopGateway call removes: prepare stopping the running gateway leaves it gone.
func writePid(t *testing.T, home string) string {
	t.Helper()
	pid := filepath.Join(home, "gateway.pid")
	if err := os.WriteFile(pid, []byte("not-a-pid\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return pid
}

func TestPrepareInstallsBundledBun(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.2.3", "bun.exe")
	_, exe, err := prepare(root, installed, home)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(installed, "runtime", "bun.exe"); exe != want {
		t.Fatalf("runtime = %q, want %q", exe, want)
	}
	if data, err := os.ReadFile(exe); err != nil || string(data) != "bun.exe of 1.2.3" {
		t.Fatalf("wrong Bun payload: %q, %v", data, err)
	}
	if names := runtimeExes(t, installed); !sameNames(names, "bun.exe") {
		t.Fatalf("the install should hold Bun only, has %v", names)
	}
}

func TestPrepareNodeBundleStaysNodeOnly(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.2.3", "node.exe")
	_, exe, err := prepare(root, installed, home)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(installed, "runtime", "node.exe"); exe != want {
		t.Fatalf("runtime = %q, want %q", exe, want)
	}
	if names := runtimeExes(t, installed); !sameNames(names, "node.exe") {
		t.Fatalf("the install should hold Node only, has %v", names)
	}
}

// Same version, same runtime: nothing is stopped, replaced or copied, as before Bun existed.
func TestPrepareNodeOverNodeSameVersionTouchesNothing(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.2.3", "node.exe")
	writeBundle(t, installed, "1.2.3", "node.exe")
	mark := filepath.Join(installed, "runtime", "marker")
	if err := os.WriteFile(mark, []byte("kept"), 0o644); err != nil {
		t.Fatal(err)
	}
	pid := writePid(t, home)
	if _, _, err := prepare(root, installed, home); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(mark); err != nil {
		t.Fatalf("the installed runtime folder was replaced: %v", err)
	}
	if _, err := os.Stat(pid); err != nil {
		t.Fatalf("the running gateway was stopped: %v", err)
	}
}

// An upgrade from a Node install to a Bun bundle of the SAME app version still switches: the
// version alone would say "nothing to do" and leave the gateway on the old runtime.
func TestPrepareNodeToBunSameVersionSwitchesAndStopsTheGateway(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.2.3", "bun.exe")
	writeBundle(t, installed, "1.2.3", "node.exe")
	pid := writePid(t, home)
	_, exe, err := prepare(root, installed, home)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(installed, "runtime", "bun.exe"); exe != want {
		t.Fatalf("runtime = %q, want %q", exe, want)
	}
	if names := runtimeExes(t, installed); !sameNames(names, "bun.exe") {
		t.Fatalf("a stale node.exe survived next to bun.exe: %v", names)
	}
	if _, err := os.Stat(pid); !os.IsNotExist(err) {
		t.Fatalf("the Node gateway still holding runtime\\node.exe was not stopped first: %v", err)
	}
}

func TestPrepareNodeToBunNewVersion(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.3.0", "bun.exe")
	writeBundle(t, installed, "1.2.3", "node.exe")
	_, exe, err := prepare(root, installed, home)
	if err != nil {
		t.Fatal(err)
	}
	if bundleruntime.FromExe(exe) != bundleruntime.Bun || !sameNames(runtimeExes(t, installed), "bun.exe") {
		t.Fatalf("not on Bun: %q, %v", exe, runtimeExes(t, installed))
	}
	if got := readVersion(filepath.Join(installed, "app")); got != "1.3.0" {
		t.Fatalf("app version = %q", got)
	}
}

func TestPrepareBunToNodeSameVersion(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.2.3", "node.exe")
	writeBundle(t, installed, "1.2.3", "bun.exe")
	pid := writePid(t, home)
	_, exe, err := prepare(root, installed, home)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(installed, "runtime", "node.exe"); exe != want {
		t.Fatalf("runtime = %q, want %q", exe, want)
	}
	if names := runtimeExes(t, installed); !sameNames(names, "node.exe") {
		t.Fatalf("a stale bun.exe survived next to node.exe: %v", names)
	}
	if _, err := os.Stat(pid); !os.IsNotExist(err) {
		t.Fatalf("the Bun gateway was not stopped first: %v", err)
	}
}

// An install folder that already holds both is read as Bun, and a bundle that carries one of them
// replaces the folder so only that one is left.
func TestPrepareLeftoverHoldingBothIsCleaned(t *testing.T) {
	root, installed, home := t.TempDir(), t.TempDir(), t.TempDir()
	writeBundle(t, installed, "1.2.3", "node.exe", "bun.exe")
	if exe := bundleruntime.Path(filepath.Join(installed, "runtime")); filepath.Base(exe) != "bun.exe" {
		t.Fatalf("a folder with both should read as Bun, got %q", exe)
	}
	writeBundle(t, root, "1.2.3", "node.exe")
	_, exe, err := prepare(root, installed, home)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(exe) != "node.exe" || !sameNames(runtimeExes(t, installed), "node.exe") {
		t.Fatalf("the leftover was not cleaned: %q, %v", exe, runtimeExes(t, installed))
	}
}

// An exe with no app beside it has nothing to copy: it runs what its own folder holds.
func TestPrepareWithoutAPayloadPicksWhatTheFolderHolds(t *testing.T) {
	home := t.TempDir()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "runtime"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "runtime", "bun.exe"), []byte("bun"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, exe, err := prepare(root, t.TempDir(), home)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(root, "runtime", "bun.exe"); exe != want {
		t.Fatalf("runtime = %q, want %q", exe, want)
	}
	empty := t.TempDir()
	_, exe, err = prepare(empty, t.TempDir(), home)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(empty, "runtime", "node.exe"); exe != want {
		t.Fatalf("with no runtime at all the launcher still asks for %q, got %q", want, exe)
	}
}

func TestBundleUpgradesWhenOnlyTheRuntimeChanges(t *testing.T) {
	root, installed := t.TempDir(), t.TempDir()
	writeBundle(t, root, "1.2.3", "node.exe")
	writeBundle(t, installed, "1.2.3", "node.exe")
	if bundleUpgrades(root, installed) {
		t.Fatal("the same version on the same runtime is not an upgrade")
	}
	writeBundle(t, root, "1.2.3", "bun.exe")
	if err := os.Remove(filepath.Join(root, "runtime", "node.exe")); err != nil {
		t.Fatal(err)
	}
	if !bundleUpgrades(root, installed) {
		t.Fatal("the same version on another runtime is an upgrade, so the open window is closed")
	}
}

func TestStartGatewayNamesTheMissingRuntime(t *testing.T) {
	t.Setenv("PATH", "")
	dir := t.TempDir()
	err := startGateway(dir, filepath.Join(dir, "runtime", "node.exe"), t.TempDir())
	if err == nil || err.Error() != "Kinbot needs its bundled Node runtime; runtime\\node.exe is missing.\n\nRe-download the Kinbot bundle." {
		t.Fatalf("Node's message changed: %v", err)
	}
	err = startGateway(dir, filepath.Join(dir, "runtime", "bun.exe"), t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "bundled Bun runtime; runtime\\bun.exe is missing") {
		t.Fatalf("Bun's message: %v", err)
	}
}
