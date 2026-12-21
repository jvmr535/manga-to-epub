// Package pdf builds self-contained PDF 1.4 files from ordered manga page
// images using only the Go standard library (plus the webp decoder already in
// go.mod).
package pdf

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"

	_ "golang.org/x/image/webp"
)

// Page represents a single image page inside a chapter.
type Page struct {
	Name string
	Data []byte
}

// Chapter groups ordered pages.
type Chapter struct {
	Title string
	Pages []Page
}

// BookConfig describes the PDF document to generate, including reader metadata.
type BookConfig struct {
	Title       string
	Series      string
	SeriesIndex string
	Authors     []string
	Artists     []string
	Description string
	Date        string
	Publisher   string
	Subjects    []string
	Language    string
	Modified    time.Time
	Chapters    []Chapter
	OnProgress  func(current, total int) // optional callback invoked as pages are processed
}

// WriteFile builds the PDF and writes it atomically to path.
func WriteFile(path string, cfg BookConfig) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("pdf mkdir: %w", err)
	}
	data, err := Build(cfg)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return fmt.Errorf("pdf write tmp: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("pdf rename: %w", err)
	}
	return nil
}

type imgPage struct {
	jpegBytes  []byte
	width      int
	height     int
	colorSpace string // "/DeviceRGB" or "/DeviceGray"
}

// Build creates a complete PDF 1.4 document in memory with one full-bleed page
// per manga image (no margins, exact aspect ratio).
func Build(cfg BookConfig) ([]byte, error) {
	var pages []imgPage
	totalInputPages := 0
	if cfg.OnProgress != nil {
		for _, ch := range cfg.Chapters {
			for _, p := range ch.Pages {
				if len(p.Data) > 0 {
					totalInputPages++
				}
			}
		}
	}
	processedPages := 0
	for _, ch := range cfg.Chapters {
		for _, p := range ch.Pages {
			if len(p.Data) == 0 {
				continue
			}
			ip, err := prepareJPEGPage(p.Data)
			if err != nil {
				return nil, fmt.Errorf("pdf page %q: %w", p.Name, err)
			}
			pages = append(pages, ip)
			processedPages++
			if cfg.OnProgress != nil {
				cfg.OnProgress(processedPages, totalInputPages)
			}
		}
	}
	if len(pages) == 0 {
		return nil, fmt.Errorf("pdf: no pages to write")
	}

	var buf bytes.Buffer
	// Header + binary comment (marks the file as containing binary bytes).
	buf.WriteString("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")

	// Object numbering plan:
	//   1: Catalog
	//   2: Pages (root tree)
	//   3: Info (metadata)
	//   For each page i (0..N-1):
	//     imgObj     = 4 + i*3
	//     contentObj = 5 + i*3
	//     pageObj    = 6 + i*3
	totalObjs := 3 + len(pages)*3
	offsets := make([]int, totalObjs+1)

	startObj := func(num int) {
		offsets[num] = buf.Len()
		fmt.Fprintf(&buf, "%d 0 obj\n", num)
	}
	endObj := func() {
		buf.WriteString("endobj\n")
	}

	// 1: Catalog
	startObj(1)
	if cfg.Language != "" {
		fmt.Fprintf(&buf, "<< /Type /Catalog /Pages 2 0 R /Lang %s >>\n", pdfString(cfg.Language))
	} else {
		buf.WriteString("<< /Type /Catalog /Pages 2 0 R >>\n")
	}
	endObj()

	// 2: Pages
	kids := make([]string, len(pages))
	for i := range pages {
		kids[i] = fmt.Sprintf("%d 0 R", 6+i*3)
	}
	startObj(2)
	fmt.Fprintf(&buf, "<< /Type /Pages /Kids [%s] /Count %d >>\n", strings.Join(kids, " "), len(pages))
	endObj()

	// 3: Info
	mod := cfg.Modified.UTC()
	if mod.IsZero() {
		mod = time.Now().UTC()
	}
	pdfDate := mod.Format("D:20060102150405Z")
	startObj(3)
	buf.WriteString("<<")
	if t := strings.TrimSpace(cfg.Title); t != "" {
		fmt.Fprintf(&buf, " /Title %s", pdfString(t))
	}
	if len(cfg.Authors) > 0 {
		fmt.Fprintf(&buf, " /Author %s", pdfString(strings.Join(cfg.Authors, ", ")))
	}
	if d := strings.TrimSpace(cfg.Description); d != "" {
		fmt.Fprintf(&buf, " /Subject %s", pdfString(d))
	} else if s := strings.TrimSpace(cfg.Series); s != "" {
		fmt.Fprintf(&buf, " /Subject %s", pdfString(s))
	}
	if len(cfg.Subjects) > 0 {
		fmt.Fprintf(&buf, " /Keywords %s", pdfString(strings.Join(cfg.Subjects, ", ")))
	}
	buf.WriteString(" /Creator (manga-to-epub)")
	buf.WriteString(" /Producer (manga-to-epub PDF builder)")
	fmt.Fprintf(&buf, " /CreationDate (%s) /ModDate (%s)", pdfDate, pdfDate)
	buf.WriteString(" >>\n")
	endObj()

	// Page objects
	for i, p := range pages {
		imgObj := 4 + i*3
		contentObj := 5 + i*3
		pageObj := 6 + i*3

		// Image XObject
		startObj(imgObj)
		fmt.Fprintf(&buf,
			"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace %s /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n",
			p.width, p.height, p.colorSpace, len(p.jpegBytes),
		)
		buf.Write(p.jpegBytes)
		buf.WriteString("\nendstream\n")
		endObj()

		// Content stream: draw the image filling the entire MediaBox.
		stream := fmt.Sprintf("q\n%d 0 0 %d 0 0 cm\n/Im%d Do\nQ\n", p.width, p.height, i)
		startObj(contentObj)
		fmt.Fprintf(&buf, "<< /Length %d >>\nstream\n%sendstream\n", len(stream), stream)
		endObj()

		// Page
		startObj(pageObj)
		fmt.Fprintf(&buf,
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Resources << /XObject << /Im%d %d 0 R >> >> /Contents %d 0 R >>\n",
			p.width, p.height, i, imgObj, contentObj,
		)
		endObj()
	}

	// Cross-reference table
	xrefOffset := buf.Len()
	fmt.Fprintf(&buf, "xref\n0 %d\n", totalObjs+1)
	buf.WriteString("0000000000 65535 f \n")
	for i := 1; i <= totalObjs; i++ {
		fmt.Fprintf(&buf, "%010d 00000 n \n", offsets[i])
	}

	// Trailer
	fmt.Fprintf(&buf, "trailer\n<< /Size %d /Root 1 0 R /Info 3 0 R >>\nstartxref\n%d\n%%%%EOF\n", totalObjs+1, xrefOffset)
	return buf.Bytes(), nil
}

// prepareJPEGPage embeds native RGB/Grayscale JPEGs without re-encoding, and
// decodes/re-encodes PNG/GIF/WebP (or CMYK JPEGs) into RGB JPEG quality 92.
func prepareJPEGPage(raw []byte) (imgPage, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err == nil && format == "jpeg" && cfg.Width > 0 && cfg.Height > 0 {
		switch cfg.ColorModel {
		case color.YCbCrModel:
			return imgPage{
				jpegBytes:  raw,
				width:      cfg.Width,
				height:     cfg.Height,
				colorSpace: "/DeviceRGB",
			}, nil
		case color.GrayModel:
			return imgPage{
				jpegBytes:  raw,
				width:      cfg.Width,
				height:     cfg.Height,
				colorSpace: "/DeviceGray",
			}, nil
		}
	}

	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return imgPage{}, fmt.Errorf("decode image: %w", err)
	}
	b := img.Bounds()
	rgba := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	// Composite onto white so transparent PNG/WebP pages don't turn black.
	draw.Draw(rgba, rgba.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(rgba, rgba.Bounds(), img, b.Min, draw.Over)

	var out bytes.Buffer
	if err := jpeg.Encode(&out, rgba, &jpeg.Options{Quality: 92}); err != nil {
		return imgPage{}, fmt.Errorf("encode jpeg: %w", err)
	}
	return imgPage{
		jpegBytes:  out.Bytes(),
		width:      b.Dx(),
		height:     b.Dy(),
		colorSpace: "/DeviceRGB",
	}, nil
}

// pdfString formats an ASCII literal string or a UTF-16BE hex string for
// non-ASCII metadata (accents, CJK, etc.).
func pdfString(s string) string {
	isASCII := true
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7e {
			isASCII = false
			break
		}
	}
	if isASCII {
		repl := strings.NewReplacer(`\`, `\\`, `(`, `\(`, `)`, `\)`)
		return "(" + repl.Replace(s) + ")"
	}
	encoded := utf16.Encode([]rune(s))
	buf := make([]byte, 2+len(encoded)*2)
	buf[0] = 0xFE
	buf[1] = 0xFF
	for i, u := range encoded {
		buf[2+i*2] = byte(u >> 8)
		buf[2+i*2+1] = byte(u)
	}
	return "<" + strings.ToUpper(hex.EncodeToString(buf)) + ">"
}
