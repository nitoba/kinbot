package forklegacy

import (
	"os"
	"path/filepath"
	"testing"
)

func symlink(target, link string) error { return os.Symlink(target, link) }

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestMoveHomeRenamesAndLinks(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, ".threebot"), filepath.Join(root, ".kinbot")
	write(t, filepath.Join(legacy, "bots", "alpha", "AGENTS.md"), "alpha")
	before, _ := os.Stat(legacy)
	out, err := MoveHome(legacy, target, symlink)
	if err != nil || out != Moved {
		t.Fatalf("got %v, %v", out, err)
	}
	after, _ := os.Stat(target)
	if !os.SameFile(before, after) {
		t.Fatal("the folder was copied, not renamed")
	}
	if data, err := os.ReadFile(filepath.Join(legacy, "bots", "alpha", "AGENTS.md")); err != nil || string(data) != "alpha" {
		t.Fatalf("the old path no longer reaches the bot: %v", err)
	}
	if out, _ := MoveHome(legacy, target, symlink); out != Done {
		t.Fatalf("a second run changed something: %v", out)
	}
}

func TestMoveHomeFinishesARunCutBeforeTheLink(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, ".threebot"), filepath.Join(root, ".kinbot")
	write(t, filepath.Join(target, ".env"), "PORT=3790")
	write(t, filepath.Join(target, MovingMark), "moving")
	if out, err := MoveHome(legacy, target, symlink); err != nil || out != Linked {
		t.Fatalf("got %v, %v", out, err)
	}
	if data, _ := os.ReadFile(filepath.Join(legacy, ".env")); string(data) != "PORT=3790" {
		t.Fatal("the link doesn't reach the folder")
	}
}

func TestMoveHomeRefusesWhenBothHoldData(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, ".threebot"), filepath.Join(root, ".kinbot")
	write(t, filepath.Join(legacy, "old"), "old")
	write(t, filepath.Join(target, "new"), "new")
	if out, _ := MoveHome(legacy, target, symlink); out != Refused {
		t.Fatalf("got %v", out)
	}
	for path, want := range map[string]string{filepath.Join(legacy, "old"): "old", filepath.Join(target, "new"): "new"} {
		if data, _ := os.ReadFile(path); string(data) != want {
			t.Fatalf("%s changed", path)
		}
	}
}

func TestMoveHomeReplacesAnEmptyFolderAndNothingIsNothing(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, ".threebot"), filepath.Join(root, ".kinbot")
	if out, _ := MoveHome(legacy, target, symlink); out != None {
		t.Fatalf("got %v", out)
	}
	write(t, filepath.Join(legacy, "x"), "x")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := MoveHome(legacy, target, symlink); err != nil || out != Moved {
		t.Fatalf("got %v, %v", out, err)
	}
}

func TestMoveHomeUndoesTheRenameWhenTheLinkFails(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, ".threebot"), filepath.Join(root, ".kinbot")
	write(t, filepath.Join(legacy, "x"), "x")
	out, err := MoveHome(legacy, target, func(string, string) error { return os.ErrPermission })
	if err == nil || out != Kept {
		t.Fatalf("got %v, %v", out, err)
	}
	if _, err := os.Stat(filepath.Join(legacy, "x")); err != nil {
		t.Fatal("the folder did not go back")
	}
	if exists(target) {
		t.Fatal("the new folder is still there")
	}
}

func TestMoveInstallAndStaleFiles(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, "Threebot"), filepath.Join(root, "Kinbot")
	write(t, filepath.Join(legacy, "Threebot.exe"), "exe")
	write(t, filepath.Join(legacy, "threebot.ico"), "ico")
	write(t, filepath.Join(legacy, "app", "package.json"), "{}")
	if moved, err := MoveInstall(legacy, target); err != nil || !moved {
		t.Fatalf("got %v, %v", moved, err)
	}
	if moved, _ := MoveInstall(legacy, target); moved {
		t.Fatal("moved twice")
	}
	if removed := RemoveStale(target); len(removed) != 2 {
		t.Fatalf("removed %v", removed)
	}
	if _, err := os.Stat(filepath.Join(target, "app", "package.json")); err != nil {
		t.Fatal("the app went with the stale files")
	}
	// Both folders: the new one is the install; the old one is left alone.
	write(t, filepath.Join(legacy, "keep"), "keep")
	if moved, _ := MoveInstall(legacy, target); moved {
		t.Fatal("merged two folders")
	}
}

func TestMoveHomeMakesNoLinkForAFreshInstallOrADeletedLink(t *testing.T) {
	root := t.TempDir()
	legacy, target := filepath.Join(root, ".threebot"), filepath.Join(root, ".kinbot")
	write(t, filepath.Join(target, ".env"), "PORT=3790")
	for i := 0; i < 2; i++ {
		if out, err := MoveHome(legacy, target, symlink); err != nil || out != None {
			t.Fatalf("run %d: got %v, %v", i+1, out, err)
		}
		if exists(legacy) {
			t.Fatal("a link appeared on a folder that was never Threebot's")
		}
	}
}
