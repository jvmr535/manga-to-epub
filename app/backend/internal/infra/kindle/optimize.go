package kindle

import (
	"archive/zip"
	"bytes"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

type optimizeProfile struct {
	maxW      int
	quality   int
	grayscale bool
}

var adaptiveProfiles = []optimizeProfile{
	{maxW: 1072, quality: 75, grayscale: true}, // Kindle Paperwhite 3 (1072x1448, 300 ppi)
	{maxW: 960, quality: 58, grayscale: true},
	{maxW: 820, quality: 46, grayscale: true},
	{maxW: 720, quality: 38, grayscale: true},
}

// OptimizeEPUB writes a compressed copy of srcPath using the default first profile.
func OptimizeEPUB(srcPath string) (string, error) {
	return OptimizeEPUBToTarget(srcPath, 0)
}

// OptimizeEPUBToTarget writes a compressed copy of srcPath to a temporary file.
// When targetBytes > 0, it tries progressively stronger grayscale JPEG profiles
// until the resulting EPUB fits under targetBytes (keeping covers in color).
// Caller must remove the returned temp file when done.
func OptimizeEPUBToTarget(srcPath string, targetBytes int64) (string, error) {
	profiles := adaptiveProfiles[:1]
	if targetBytes > 0 {
		profiles = adaptiveProfiles
	}

	var bestPath string
	var bestSize int64 = -1

	for _, prof := range profiles {
		outPath, size, err := buildOptimizedEPUB(srcPath, prof)
		if err != nil {
			if bestPath != "" {
				_ = os.Remove(bestPath)
			}
			return "", err
		}
		if bestSize == -1 || size < bestSize {
			if bestPath != "" {
				_ = os.Remove(bestPath)
			}
			bestPath = outPath
			bestSize = size
		} else {
			_ = os.Remove(outPath)
		}
		if targetBytes <= 0 || size <= targetBytes {
			return bestPath, nil
		}
	}
	return bestPath, nil
}

func buildOptimizedEPUB(srcPath string, prof optimizeProfile) (string, int64, error) {
	zr, err := zip.OpenReader(srcPath)
	if err != nil {
		return "", 0, fmt.Errorf("open epub: %w", err)
	}
	defer zr.Close()

	tmp, err := os.CreateTemp("", "hanko-kindle-*.epub")
	if err != nil {
		return "", 0, fmt.Errorf("create temp epub: %w", err)
	}
	tmpPath := tmp.Name()
	zw := zip.NewWriter(tmp)

	cleanup := func() {
		_ = zw.Close()
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}

	renames := make(map[string]string)
	type pendingImage struct {
		newName string
		data    []byte
	}
	var otherFiles []*zip.File
	var images []pendingImage

	for _, f := range zr.File {
		if f.Name == "mimetype" {
			data, err := readZipEntry(f)
			if err != nil {
				cleanup()
				return "", 0, err
			}
			w, err := zw.CreateHeader(&zip.FileHeader{Name: "mimetype", Method: zip.Store})
			if err != nil {
				cleanup()
				return "", 0, err
			}
			if _, err := w.Write(data); err != nil {
				cleanup()
				return "", 0, err
			}
			continue
		}

		lower := strings.ToLower(f.Name)
		ext := filepath.Ext(lower)
		if isImageExt(ext) {
			raw, err := readZipEntry(f)
			if err != nil {
				cleanup()
				return "", 0, err
			}
			// Keep cover images in color for Kindle library thumbnails.
			base := filepath.Base(lower)
			isCover := strings.Contains(lower, "cover") || strings.HasPrefix(base, "page_0001.")
			optData, converted := reencodeImage(raw, ext, prof.maxW, prof.quality, prof.grayscale && !isCover)
			newName := f.Name
			if converted && (ext == ".png" || ext == ".webp" || ext == ".gif") {
				newName = strings.TrimSuffix(f.Name, filepath.Ext(f.Name)) + ".jpg"
				renames[filepath.Base(f.Name)] = filepath.Base(newName)
			}
			images = append(images, pendingImage{newName: newName, data: optData})
			continue
		}
		otherFiles = append(otherFiles, f)
	}

	for _, img := range images {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: img.newName, Method: zip.Store})
		if err != nil {
			cleanup()
			return "", 0, err
		}
		if _, err := w.Write(img.data); err != nil {
			cleanup()
			return "", 0, err
		}
	}

	for _, f := range otherFiles {
		raw, err := readZipEntry(f)
		if err != nil {
			cleanup()
			return "", 0, err
		}
		if len(renames) > 0 && isTextEntry(f.Name) {
			text := string(raw)
			isOPF := strings.HasSuffix(strings.ToLower(f.Name), ".opf")
			if isOPF {
				text = updateOPFImageEntries(text, renames)
			} else {
				for oldBase, newBase := range renames {
					text = strings.ReplaceAll(text, oldBase, newBase)
				}
			}
			raw = []byte(text)
		}
		w, err := zw.CreateHeader(&zip.FileHeader{Name: f.Name, Method: zip.Deflate})
		if err != nil {
			cleanup()
			return "", 0, err
		}
		if _, err := w.Write(raw); err != nil {
			cleanup()
			return "", 0, err
		}
	}

	if err := zw.Close(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return "", 0, err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", 0, err
	}
	info, err := os.Stat(tmpPath)
	if err != nil {
		_ = os.Remove(tmpPath)
		return "", 0, err
	}
	return tmpPath, info.Size(), nil
}

func updateOPFImageEntries(text string, renames map[string]string) string {
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		for oldBase, newBase := range renames {
			if strings.Contains(line, oldBase) {
				line = strings.ReplaceAll(line, oldBase, newBase)
				line = strings.ReplaceAll(line, `media-type="image/png"`, `media-type="image/jpeg"`)
				line = strings.ReplaceAll(line, `media-type="image/webp"`, `media-type="image/jpeg"`)
				line = strings.ReplaceAll(line, `media-type="image/gif"`, `media-type="image/jpeg"`)
			}
		}
		lines[i] = line
	}
	return strings.Join(lines, "\n")
}

func readZipEntry(f *zip.File) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

func isImageExt(ext string) bool {
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif":
		return true
	}
	return false
}

func isTextEntry(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	return ext == ".opf" || ext == ".xhtml" || ext == ".html" || ext == ".ncx" || ext == ".xml"
}

func reencodeImage(raw []byte, ext string, maxW, quality int, toGray bool) ([]byte, bool) {
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return raw, false
	}
	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	targetW, targetH := w, h
	resized := false
	if maxW > 0 && w > maxW {
		targetW = maxW
		targetH = int(float64(h) * (float64(maxW) / float64(w)))
		if targetH < 1 {
			targetH = 1
		}
		resized = true
	}

	var img image.Image
	if toGray {
		gray := image.NewGray(image.Rect(0, 0, targetW, targetH))
		draw.CatmullRom.Scale(gray, gray.Bounds(), src, bounds, draw.Src, nil)
		img = gray
	} else if resized {
		dst := image.NewRGBA(image.Rect(0, 0, targetW, targetH))
		draw.CatmullRom.Scale(dst, dst.Bounds(), src, bounds, draw.Src, nil)
		img = dst
	} else {
		img = src
	}

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
		return raw, false
	}

	isNonJPEG := ext == ".png" || ext == ".webp" || ext == ".gif"
	if !isNonJPEG && buf.Len() >= len(raw) {
		return raw, false
	}
	return buf.Bytes(), true
}
