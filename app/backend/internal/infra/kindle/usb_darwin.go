//go:build darwin

package kindle

import (
	"os"
	"path/filepath"
)

func candidateRoots() []string {
	entries, err := os.ReadDir("/Volumes")
	if err != nil {
		return nil
	}
	roots := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		roots = append(roots, filepath.Join("/Volumes", e.Name()))
	}
	return roots
}
