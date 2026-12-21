//go:build linux

package kindle

import (
	"os"
	"path/filepath"
)

func candidateRoots() []string {
	bases := []string{"/mnt", "/media"}
	if user := os.Getenv("USER"); user != "" {
		bases = append(bases,
			filepath.Join("/media", user),
			filepath.Join("/run/media", user),
		)
	}
	var roots []string
	for _, base := range bases {
		entries, err := os.ReadDir(base)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			roots = append(roots, filepath.Join(base, e.Name()))
		}
	}
	return roots
}
