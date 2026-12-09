// Package forklegacy moves what Kinbot for Windows kept under its Threebot names: the data folder
// (%USERPROFILE%\.threebot) and the app folder (%LOCALAPPDATA%\Programs\Threebot). Each is renamed, never
// copied, and the old data folder stays behind as a junction: T3 Code's projects still name the bots by that
// path. The gateway does the same for the data folder when it starts (server/fork-home-migration.mts); doing it
// here too means the launcher reads the real .env and gateway.pid. Pure Go, so it is tested off Windows.
package forklegacy

import (
	"errors"
	"os"
	"path/filepath"
)

// MovingMark is written in the old folder before it is renamed, so it is in the new one after: the proof that a new folder with
// no old one beside it is a move that was cut (it gets its link), not a fresh install or one whose link the person deleted.
const MovingMark = ".moving-from-threebot"

// Link makes `link` point at `target`. On Windows it is a junction (no administrator rights); tests pass their own.
type Link func(target, link string) error

// Outcome says what a move did.
type Outcome string

const (
	None    Outcome = "none"    // nothing to move
	Done    Outcome = "done"    // already moved: the old name is a link to the new
	Moved   Outcome = "moved"   // renamed, and the link made
	Linked  Outcome = "linked"  // the new folder was there, the link was not (a run cut in between)
	Refused Outcome = "refused" // both hold data: nothing was changed
	Kept    Outcome = "kept"    // can't be renamed or linked: the old folder stays where it is
)

func isLink(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode()&os.ModeSymlink != 0
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func isEmptyDir(path string) bool {
	entries, err := os.ReadDir(path)
	return err == nil && len(entries) == 0
}

func sameFolder(a, b string) bool {
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && ra == rb
}

// MoveHome renames legacy to target and leaves legacy as a link to it.
func MoveHome(legacy, target string, link Link) (Outcome, error) {
	from, to := exists(legacy), exists(target)
	switch {
	case !from && !to:
		return None, nil
	case from && sameFolder(legacy, target) && isLink(legacy):
		_ = os.Remove(filepath.Join(target, MovingMark)) // every step the launcher does is done: the gateway finishes the rest and clears it
		return Done, nil
	case !from && to:
		if !exists(filepath.Join(target, MovingMark)) {
			return None, nil // a fresh install, or the link was deleted: nothing to link
		}
		if err := link(target, legacy); err != nil {
			return Kept, err
		}
		return Linked, nil
	}
	if to {
		if isLink(target) || !isEmptyDir(target) {
			return Refused, nil
		}
		if err := os.Remove(target); err != nil { // an empty folder the new name made on its own: replaced, never merged
			return Kept, err
		}
	}
	if err := os.WriteFile(filepath.Join(legacy, MovingMark), []byte("moving\n"), 0o644); err != nil {
		return Kept, err
	}
	if err := os.Rename(legacy, target); err != nil {
		_ = os.Remove(filepath.Join(legacy, MovingMark))
		return Kept, err
	}
	if err := link(target, legacy); err != nil {
		_ = os.Rename(target, legacy) // no link, no move: the stored paths would not resolve
		_ = os.Remove(filepath.Join(legacy, MovingMark))
		return Kept, err
	}
	return Moved, nil
}

// MoveInstall renames the app folder (Programs\Threebot to Programs\Kinbot) and returns whether it did. When both
// exist the new one is the install and the old one is left alone.
func MoveInstall(legacy, target string) (bool, error) {
	if !exists(legacy) || exists(target) {
		return false, nil
	}
	if err := os.Rename(legacy, target); err != nil {
		return false, err
	}
	return true, nil
}

// StaleFiles are what an install moved from the old app folder still holds under the old names: the launcher
// and icon the new bundle replaces. Removing them is best effort: one in use stays until the next run.
var StaleFiles = []string{"Threebot.exe", "threebot.ico"}

// RemoveStale deletes StaleFiles from dir, returning the ones it removed.
func RemoveStale(dir string) []string {
	var removed []string
	for _, name := range StaleFiles {
		path := filepath.Join(dir, name)
		if err := os.Remove(path); err == nil {
			removed = append(removed, name)
		} else if !errors.Is(err, os.ErrNotExist) {
			continue
		}
	}
	return removed
}
