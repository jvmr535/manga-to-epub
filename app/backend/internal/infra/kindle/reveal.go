package kindle

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// RevealInFileManager opens the OS file manager highlighting path (or opening it if it is a directory).
func RevealInFileManager(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("arquivo ou pasta não encontrado: %w", err)
	}
	isDir := info.IsDir()

	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		if isDir {
			cmd = exec.Command("open", path)
		} else {
			cmd = exec.Command("open", "-R", path)
		}
	case "windows":
		if isDir {
			cmd = exec.Command("explorer", path)
		} else {
			cmd = exec.Command("explorer", "/select,"+path)
		}
	default:
		target := path
		if !isDir {
			target = filepath.Dir(path)
		}
		cmd = exec.Command("xdg-open", target)
	}

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("abrir gerenciador de arquivos: %w", err)
	}
	return nil
}
