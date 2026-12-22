package kindle

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"manga-to-epub/internal/domain"
)

const mtpDetectScript = `
import json
from calibre.devices.scanner import DeviceScanner

s = DeviceScanner()
s.scan()
out = []
for dev in (s.devices or []):
    vid = getattr(dev, 'vendor_id', 0)
    if vid == 0x1949:
        serial = str(getattr(dev, 'serial', '') or '')
        pid = int(getattr(dev, 'product_id', 0) or 0)
        name = str(getattr(dev, 'product', '') or 'Kindle (MTP)')
        out.append({
            'id': 'mtp:' + (serial if serial else f'{vid:04x}:{pid:04x}'),
            'name': name,
            'serial': serial,
            'pid': pid,
        })
print('__MTP_JSON__:' + json.dumps(out))
`

const mtpTransferScript = `
import json, os, sys
from calibre.devices.scanner import DeviceScanner
from calibre.devices.mtp.driver import MTP_DEVICE

src_path = sys.argv[1]
rel_dir = sys.argv[2]
file_name = sys.argv[3]
overwrite = sys.argv[4] == '1'

def emit(obj):
    import json
    print('__MTP_JSON__:' + json.dumps(obj), flush=True)

if not os.path.isfile(src_path):
    emit({'status': 'error', 'error': 'arquivo de origem não encontrado'})
    sys.exit(0)

s = DeviceScanner()
s.scan()
d = MTP_DEVICE(None)
d.startup()
try:
    dev = d.detect_managed_devices(s.devices)
    if not dev:
        emit({'status': 'error', 'error': 'nenhum Kindle MTP encontrado'})
        sys.exit(0)
    try:
        d.open(dev, None)
    except Exception as e:
        msg = str(e)
        if 'busy' in msg.lower() or 'claim' in msg.lower() or 'access' in msg.lower() or 'locked' in msg.lower():
            emit({'status': 'error', 'error': 'Kindle ocupado (feche o Calibre se estiver aberto e tente novamente)'})
        else:
            emit({'status': 'error', 'error': f'falha ao abrir Kindle via MTP: {msg}'})
        sys.exit(0)

    fc = d.filesystem_cache
    if not fc or not fc.entries:
        emit({'status': 'error', 'error': 'armazenamento interno do Kindle não encontrado'})
        sys.exit(0)

    storage = fc.entries[0]
    parent = storage
    parts = [p for p in rel_dir.replace('\\', '/').split('/') if p and p != '.']
    for part in parts:
        nxt = parent.folder_named(part)
        if nxt is None:
            nxt = d.create_folder(parent, part)
        parent = nxt

    dest_path = '/'.join(parts + [file_name])
    if not overwrite and parent.file_named(file_name) is not None:
        emit({'status': 'skipped_exists', 'destPath': dest_path})
        sys.exit(0)

    size = os.path.getsize(src_path)
    with open(src_path, 'rb') as f:
        d.put_file(parent, file_name, f, size, replace=overwrite)

    emit({'status': 'ok', 'destPath': dest_path})
except Exception as e:
    emit({'status': 'error', 'error': str(e)})
finally:
    try:
        d.shutdown()
    except Exception:
        pass
`

func findCalibreDebug() (string, bool) {
	if p, err := exec.LookPath("calibre-debug"); err == nil {
		return p, true
	}
	var candidates []string
	switch runtime.GOOS {
	case "darwin":
		candidates = []string{
			"/Applications/calibre.app/Contents/MacOS/calibre-debug",
			filepath.Join(os.Getenv("HOME"), "Applications/calibre.app/Contents/MacOS/calibre-debug"),
		}
	case "windows":
		candidates = []string{
			`C:\Program Files\Calibre2\calibre-debug.exe`,
			`C:\Program Files (x86)\Calibre2\calibre-debug.exe`,
		}
	default:
		candidates = []string{"/usr/bin/calibre-debug", "/usr/local/bin/calibre-debug"}
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c, true
		}
	}
	return "", false
}

func extractMTPJSON(output string) (string, bool) {
	const marker = "__MTP_JSON__:"
	lines := strings.Split(output, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if strings.HasPrefix(line, marker) {
			return strings.TrimPrefix(line, marker), true
		}
	}
	return "", false
}

// DetectMTPKindles uses Calibre's bundled DeviceScanner (when installed) to
// discover newer 2024+ Kindles that use MTP instead of USB Mass Storage.
// It does NOT open an MTP session so it is fast and never contends with Calibre.
func DetectMTPKindles(ctx context.Context) []domain.KindleDevice {
	bin, ok := findCalibreDebug()
	if !ok {
		return nil
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	cmd := exec.CommandContext(cctx, bin, "-c", mtpDetectScript)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		return nil
	}
	raw, found := extractMTPJSON(out.String())
	if !found {
		return nil
	}
	var items []struct {
		ID     string `json:"id"`
		Name   string `json:"name"`
		Serial string `json:"serial"`
		PID    int    `json:"pid"`
	}
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return nil
	}
	devices := make([]domain.KindleDevice, 0, len(items))
	for _, it := range items {
		mount := "mtp://" + it.Serial
		if it.Serial == "" {
			mount = fmt.Sprintf("mtp://1949-%04x", it.PID)
		}
		name := strings.TrimSpace(it.Name)
		if name == "" {
			name = "Kindle"
		}
		devices = append(devices, domain.KindleDevice{
			ID:        it.ID,
			Name:      name,
			MountPath: mount,
			DocsPath:  "documents",
			Transport: "mtp",
		})
	}
	return devices
}

// TransferMTP copies a local file to a connected MTP Kindle using Calibre's
// built-in MTP driver (calibre-debug).
func TransferMTP(ctx context.Context, srcPath, relDestDir, fileName string, overwrite bool) (destPath string, skipped bool, err error) {
	bin, ok := findCalibreDebug()
	if !ok {
		return "", false, fmt.Errorf("Calibre (calibre-debug) não encontrado para transferência MTP")
	}
	ow := "0"
	if overwrite {
		ow = "1"
	}
	cmd := exec.CommandContext(ctx, bin, "-c", mtpTransferScript, "--", srcPath, relDestDir, fileName, ow)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	runErr := cmd.Run()

	raw, found := extractMTPJSON(out.String())
	if !found {
		msg := strings.TrimSpace(out.String())
		if len(msg) > 300 {
			msg = msg[len(msg)-300:]
		}
		if runErr != nil {
			if msg != "" {
				return "", false, fmt.Errorf("erro MTP via Calibre (%v): %s", runErr, msg)
			}
			return "", false, fmt.Errorf("erro MTP via Calibre: %v", runErr)
		}
		return "", false, fmt.Errorf("resposta inválida do driver MTP do Calibre")
	}
	var resp struct {
		Status   string `json:"status"`
		DestPath string `json:"destPath"`
		Error    string `json:"error"`
	}
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		return "", false, fmt.Errorf("erro ao ler resposta MTP: %w", err)
	}
	switch resp.Status {
	case "ok":
		return resp.DestPath, false, nil
	case "skipped_exists":
		return resp.DestPath, true, nil
	default:
		if resp.Error == "" {
			resp.Error = "falha desconhecida ao transferir via MTP"
		}
		return "", false, fmt.Errorf("%s", resp.Error)
	}
}
