package kindle

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	"manga-to-epub/internal/domain"
)

// USBDetector finds mounted Kindle devices on the current OS.
// candidateRoots is implemented per-OS in usb_{darwin,linux,windows}.go.
type USBDetector struct{}

// NewUSBDetector creates a new USB device detector.
func NewUSBDetector() *USBDetector { return &USBDetector{} }

// Detect returns all mounted Kindle Mass Storage devices found on the host.
func (d *USBDetector) Detect(ctx context.Context) ([]domain.KindleDevice, error) {
	roots := candidateRoots()
	var devices []domain.KindleDevice
	seen := make(map[string]bool)

	for _, root := range roots {
		select {
		case <-ctx.Done():
			return devices, ctx.Err()
		default:
		}
		if root == "" {
			continue
		}
		clean := filepath.Clean(root)
		if seen[clean] {
			continue
		}
		if !isKindleRoot(clean) {
			continue
		}
		seen[clean] = true
		freeB, totalB := diskSpace(clean)
		devices = append(devices, domain.KindleDevice{
			ID:         clean,
			Name:       filepath.Base(clean),
			MountPath:  clean,
			DocsPath:   filepath.Join(clean, "documents"),
			FreeBytes:  freeB,
			TotalBytes: totalB,
			Transport:  "usb_mass_storage",
		})
	}
	if len(devices) == 0 {
		devices = append(devices, DetectMTPKindles(ctx)...)
	}
	return devices, nil
}

// InspectManualPath validates a user-chosen mount/documents folder.
func InspectManualPath(mountPath string) (domain.KindleDevice, bool) {
	clean := filepath.Clean(strings.TrimSpace(mountPath))
	if clean == "" || clean == "." {
		return domain.KindleDevice{}, false
	}
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return domain.KindleDevice{}, false
	}
	docs := clean
	if strings.ToLower(filepath.Base(clean)) != "documents" {
		sub := filepath.Join(clean, "documents")
		if s, err := os.Stat(sub); err == nil && s.IsDir() {
			docs = sub
		}
	}
	freeB, totalB := diskSpace(clean)
	name := filepath.Base(clean)
	if name == "" || name == string(filepath.Separator) {
		name = clean
	}
	return domain.KindleDevice{
		ID:         clean,
		Name:       name,
		MountPath:  clean,
		DocsPath:   docs,
		FreeBytes:  freeB,
		TotalBytes: totalB,
		Transport:  "manual",
	}, true
}

// isKindleRoot returns true when root contains documents/ and either
// system/version.txt or a volume name containing "kindle".
func isKindleRoot(root string) bool {
	docsInfo, err := os.Stat(filepath.Join(root, "documents"))
	if err != nil || !docsInfo.IsDir() {
		return false
	}
	if _, err := os.Stat(filepath.Join(root, "system", "version.txt")); err == nil {
		return true
	}
	base := strings.ToLower(filepath.Base(root))
	return strings.Contains(base, "kindle")
}
