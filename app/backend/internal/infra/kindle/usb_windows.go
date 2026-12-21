//go:build windows

package kindle

import "os"

func candidateRoots() []string {
	var roots []string
	for drive := 'D'; drive <= 'Z'; drive++ {
		root := string(drive) + `:\`
		if info, err := os.Stat(root); err == nil && info.IsDir() {
			roots = append(roots, root)
		}
	}
	return roots
}
