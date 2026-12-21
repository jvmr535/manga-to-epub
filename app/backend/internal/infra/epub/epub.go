// Package epub builds Kindle-compatible fixed-layout EPUB 3 files from ordered
// manga page images using only the Go standard library (plus the webp config
// decoder already in go.mod).
package epub

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "golang.org/x/image/webp"
)

// Direction controls page-progression-direction in the EPUB spine.
const (
	DirectionRTL = "rtl" // Mangá (direita → esquerda)
	DirectionLTR = "ltr" // HQ / Webtoon (esquerda → direita)
)

// Page represents a single image page inside a chapter.
type Page struct {
	Name string // original filename (used only as fallback for extension)
	Data []byte // raw image bytes (JPEG, PNG, GIF, or WebP)
}

// Chapter groups ordered pages under a TOC entry.
type Chapter struct {
	Title string
	Pages []Page
}

// BookConfig describes the EPUB book to generate, including Calibre-compatible metadata.
type BookConfig struct {
	ID          string    // unique identifier (generated if empty)
	Title       string    // book title (e.g. "BEASTARS - Volume 01")
	Series      string    // series name (calibre:series / belongs-to-collection)
	SeriesIndex string    // volume or chapter number (e.g. "1", "10.5")
	Authors     []string  // dc:creator (role aut)
	Artists     []string  // dc:creator (role ill, skipped if already in Authors)
	Description string    // dc:description (synopsis)
	Date        string    // dc:date (YYYY or YYYY-MM-DD)
	Publisher   string    // dc:publisher (e.g. "MangaDex")
	Subjects    []string  // dc:subject (genres/tags)
	Language    string    // BCP 47 tag (default "pt-BR")
	Direction   string    // "rtl" (default) or "ltr"
	Modified    time.Time // UTC modification timestamp (default time.Now().UTC())
	Chapters    []Chapter
	OnProgress  func(current, total int) // optional callback invoked as pages are processed
}

// WriteFile builds the EPUB and writes it atomically to path.
func WriteFile(path string, cfg BookConfig) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("epub mkdir: %w", err)
	}
	data, err := Build(cfg)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return fmt.Errorf("epub write tmp: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("epub rename: %w", err)
	}
	return nil
}

type flatPage struct {
	index    int // 1-based global index
	fileName string
	imgName  string
	media    string
	width    int
	height   int
	data     []byte
}

type tocEntry struct {
	title    string
	fileName string // relative to OEBPS/, e.g. "pages/page_0001.xhtml"
}

// Build creates a complete EPUB 3 fixed-layout archive in memory.
func Build(cfg BookConfig) ([]byte, error) {
	var pages []flatPage
	var toc []tocEntry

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
		firstIdx := len(pages) + 1
		added := 0
		for _, p := range ch.Pages {
			if len(p.Data) == 0 {
				continue
			}
			idx := len(pages) + 1
			imgData := p.Data
			media, ext := detectImageFormat(imgData, p.Name)
			// Kindle / Send to Kindle have patchy WebP/GIF support inside EPUB;
			// normalize non-JPEG images to high-quality JPEG while preserving color.
			if media != "image/jpeg" {
				if jpgData, ok := convertToJPEG(imgData, 90); ok {
					imgData = jpgData
					media = "image/jpeg"
					ext = ".jpg"
				}
			}
			w, h := decodeDimensions(imgData)
			pages = append(pages, flatPage{
				index:    idx,
				fileName: fmt.Sprintf("pages/page_%04d.xhtml", idx),
				imgName:  fmt.Sprintf("images/page_%04d%s", idx, ext),
				media:    media,
				width:    w,
				height:   h,
				data:     imgData,
			})
			added++
			processedPages++
			if cfg.OnProgress != nil {
				cfg.OnProgress(processedPages, totalInputPages)
			}
		}
		if added > 0 {
			title := strings.TrimSpace(ch.Title)
			if title == "" {
				title = fmt.Sprintf("Capítulo %d", len(toc)+1)
			}
			toc = append(toc, tocEntry{
				title:    title,
				fileName: fmt.Sprintf("pages/page_%04d.xhtml", firstIdx),
			})
		}
	}

	if len(pages) == 0 {
		return nil, fmt.Errorf("epub: nenhuma página encontrada para gerar o livro")
	}

	lang := strings.TrimSpace(cfg.Language)
	if lang == "" {
		lang = "pt-BR"
	}
	dir := strings.ToLower(strings.TrimSpace(cfg.Direction))
	if dir != DirectionRTL {
		dir = DirectionLTR
	}
	mod := cfg.Modified.UTC()
	if mod.IsZero() {
		mod = time.Now().UTC()
	}
	title := strings.TrimSpace(cfg.Title)
	if title == "" {
		title = "Mangá"
	}
	bookID := strings.TrimSpace(cfg.ID)
	if bookID == "" {
		bookID = fmt.Sprintf("urn:manga-to-epub:%d:%s", mod.UnixNano(), sanitizeID(title))
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	// 1. mimetype MUST be the first entry and MUST be stored uncompressed (EPUB spec).
	mh := &zip.FileHeader{
		Name:   "mimetype",
		Method: zip.Store,
	}
	mw, err := zw.CreateHeader(mh)
	if err != nil {
		return nil, err
	}
	if _, err := mw.Write([]byte("application/epub+zip")); err != nil {
		return nil, err
	}

	// 2. META-INF/container.xml
	if err := writeZipFile(zw, "META-INF/container.xml", []byte(containerXML)); err != nil {
		return nil, err
	}

	// 3. OEBPS/style.css
	if err := writeZipFile(zw, "OEBPS/style.css", []byte(styleCSS)); err != nil {
		return nil, err
	}

	// 4. OEBPS/content.opf
	opf := buildOPF(bookID, title, lang, dir, mod, cfg, pages)
	if err := writeZipFile(zw, "OEBPS/content.opf", []byte(opf)); err != nil {
		return nil, err
	}

	// 5. OEBPS/nav.xhtml (EPUB 3 navigation)
	nav := buildNavXHTML(title, lang, toc)
	if err := writeZipFile(zw, "OEBPS/nav.xhtml", []byte(nav)); err != nil {
		return nil, err
	}

	// 6. OEBPS/toc.ncx (EPUB 2 fallback for older Kindles)
	ncx := buildTOCNCX(bookID, title, toc)
	if err := writeZipFile(zw, "OEBPS/toc.ncx", []byte(ncx)); err != nil {
		return nil, err
	}

	// 7. Images & XHTML pages
	for _, p := range pages {
		// Store images uncompressed (they are already compressed) for faster packing and reading.
		ih := &zip.FileHeader{
			Name:   "OEBPS/" + p.imgName,
			Method: zip.Store,
		}
		iw, err := zw.CreateHeader(ih)
		if err != nil {
			return nil, err
		}
		if _, err := iw.Write(p.data); err != nil {
			return nil, err
		}

		xhtml := buildPageXHTML(title, lang, p)
		if err := writeZipFile(zw, "OEBPS/"+p.fileName, []byte(xhtml)); err != nil {
			return nil, err
		}
	}

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func writeZipFile(zw *zip.Writer, name string, data []byte) error {
	w, err := zw.Create(name)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func detectImageFormat(data []byte, fallbackName string) (mediaType, ext string) {
	switch {
	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		return "image/jpeg", ".jpg"
	case len(data) >= 8 && string(data[:8]) == "\x89PNG\r\n\x1a\n":
		return "image/png", ".png"
	case len(data) >= 6 && (string(data[:6]) == "GIF87a" || string(data[:6]) == "GIF89a"):
		return "image/gif", ".gif"
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "image/webp", ".webp"
	}
	switch strings.ToLower(filepath.Ext(fallbackName)) {
	case ".png":
		return "image/png", ".png"
	case ".gif":
		return "image/gif", ".gif"
	case ".webp":
		return "image/webp", ".webp"
	default:
		return "image/jpeg", ".jpg"
	}
}

func convertToJPEG(data []byte, quality int) ([]byte, bool) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, false
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
		return nil, false
	}
	return buf.Bytes(), true
}

func decodeDimensions(data []byte) (int, int) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		// Sensible manga portrait fallback if image header cannot be decoded.
		return 1072, 1448
	}
	return cfg.Width, cfg.Height
}

func esc(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

func sanitizeID(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
		case r == ' ' || r == '-' || r == '_':
			b.WriteRune('-')
		}
	}
	if b.Len() == 0 {
		return "book"
	}
	return b.String()
}

const containerXML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`

const styleCSS = `@page {
  margin: 0;
  padding: 0;
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background-color: #ffffff;
}
.page {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  text-align: center;
}
.page svg {
  width: 100%;
  height: 100%;
  display: block;
  margin: 0;
  padding: 0;
}
`

func buildOPF(id, title, lang, dir string, mod time.Time, cfg BookConfig, pages []flatPage) string {
	writingMode := "horizontal-rl"
	if dir == DirectionLTR {
		writingMode = "horizontal-lr"
	}
	first := pages[0]
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	b.WriteString(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" prefix="rendition: http://www.idpf.org/vocab/rendition/#">` + "\n")
	b.WriteString(`  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">` + "\n")
	fmt.Fprintf(&b, `    <dc:identifier id="pub-id">%s</dc:identifier>`+"\n", esc(id))
	fmt.Fprintf(&b, `    <dc:title>%s</dc:title>`+"\n", esc(title))
	fmt.Fprintf(&b, `    <dc:language>%s</dc:language>`+"\n", esc(lang))

	// Calibre-compatible creators (authors + illustrators)
	creatorIdx := 0
	seenCreator := map[string]bool{}
	for _, author := range cfg.Authors {
		author = strings.TrimSpace(author)
		if author == "" || seenCreator[strings.ToLower(author)] {
			continue
		}
		seenCreator[strings.ToLower(author)] = true
		creatorIdx++
		cid := fmt.Sprintf("creator-%d", creatorIdx)
		fmt.Fprintf(&b, `    <dc:creator id="%s">%s</dc:creator>`+"\n", cid, esc(author))
		fmt.Fprintf(&b, `    <meta refines="#%s" property="role" scheme="marc:relators">aut</meta>`+"\n", cid)
	}
	for _, artist := range cfg.Artists {
		artist = strings.TrimSpace(artist)
		if artist == "" || seenCreator[strings.ToLower(artist)] {
			continue
		}
		seenCreator[strings.ToLower(artist)] = true
		creatorIdx++
		cid := fmt.Sprintf("creator-%d", creatorIdx)
		fmt.Fprintf(&b, `    <dc:creator id="%s">%s</dc:creator>`+"\n", cid, esc(artist))
		fmt.Fprintf(&b, `    <meta refines="#%s" property="role" scheme="marc:relators">ill</meta>`+"\n", cid)
	}

	if desc := strings.TrimSpace(cfg.Description); desc != "" {
		fmt.Fprintf(&b, `    <dc:description>%s</dc:description>`+"\n", esc(desc))
	}
	if date := strings.TrimSpace(cfg.Date); date != "" {
		fmt.Fprintf(&b, `    <dc:date>%s</dc:date>`+"\n", esc(date))
	}
	if pub := strings.TrimSpace(cfg.Publisher); pub != "" {
		fmt.Fprintf(&b, `    <dc:publisher>%s</dc:publisher>`+"\n", esc(pub))
	}
	for _, subj := range cfg.Subjects {
		subj = strings.TrimSpace(subj)
		if subj != "" {
			fmt.Fprintf(&b, `    <dc:subject>%s</dc:subject>`+"\n", esc(subj))
		}
	}
	fmt.Fprintf(&b, `    <meta property="dcterms:modified">%s</meta>`+"\n", mod.Format("2006-01-02T15:04:05Z"))
	// EPUB 3 Fixed-Layout properties
	b.WriteString(`    <meta property="rendition:layout">pre-paginated</meta>` + "\n")
	b.WriteString(`    <meta property="rendition:orientation">portrait</meta>` + "\n")
	b.WriteString(`    <meta property="rendition:spread">none</meta>` + "\n")
	// Kindle comic / manga hints
	b.WriteString(`    <meta name="fixed-layout" content="true"/>` + "\n")
	fmt.Fprintf(&b, `    <meta name="original-resolution" content="%dx%d"/>`+"\n", first.width, first.height)
	b.WriteString(`    <meta name="book-type" content="comic"/>` + "\n")
	b.WriteString(`    <meta name="zero-gutter" content="true"/>` + "\n")
	b.WriteString(`    <meta name="zero-margin" content="true"/>` + "\n")
	b.WriteString(`    <meta name="ke-border-color" content="#FFFFFF"/>` + "\n")
	b.WriteString(`    <meta name="ke-border-width" content="0"/>` + "\n")
	fmt.Fprintf(&b, `    <meta name="primary-writing-mode" content="%s"/>`+"\n", writingMode)
	b.WriteString(`    <meta name="cover" content="img_0001"/>` + "\n")
	// Calibre & EPUB 3 series metadata
	if series := strings.TrimSpace(cfg.Series); series != "" {
		fmt.Fprintf(&b, `    <meta property="belongs-to-collection" id="series">%s</meta>`+"\n", esc(series))
		b.WriteString(`    <meta refines="#series" property="collection-type">series</meta>` + "\n")
		fmt.Fprintf(&b, `    <meta name="calibre:series" content="%s"/>`+"\n", esc(series))
		if idx := strings.TrimSpace(cfg.SeriesIndex); idx != "" {
			fmt.Fprintf(&b, `    <meta refines="#series" property="group-position">%s</meta>`+"\n", esc(idx))
			fmt.Fprintf(&b, `    <meta name="calibre:series_index" content="%s"/>`+"\n", esc(idx))
		}
	}
	b.WriteString(`  </metadata>` + "\n")

	b.WriteString(`  <manifest>` + "\n")
	b.WriteString(`    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` + "\n")
	b.WriteString(`    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>` + "\n")
	b.WriteString(`    <item id="css" href="style.css" media-type="text/css"/>` + "\n")
	for _, p := range pages {
		props := ""
		if p.index == 1 {
			props = ` properties="cover-image"`
		}
		fmt.Fprintf(&b, `    <item id="img_%04d" href="%s" media-type="%s"%s/>`+"\n", p.index, esc(p.imgName), esc(p.media), props)
		fmt.Fprintf(&b, `    <item id="page_%04d" href="%s" media-type="application/xhtml+xml"/>`+"\n", p.index, esc(p.fileName))
	}
	b.WriteString(`  </manifest>` + "\n")

	fmt.Fprintf(&b, `  <spine toc="ncx" page-progression-direction="%s">`+"\n", dir)
	for _, p := range pages {
		fmt.Fprintf(&b, `    <itemref idref="page_%04d" properties="rendition:layout-pre-paginated rendition:spread-none"/>`+"\n", p.index)
	}
	b.WriteString(`  </spine>` + "\n")
	b.WriteString(`</package>` + "\n")
	return b.String()
}

func buildNavXHTML(title, lang string, toc []tocEntry) string {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	fmt.Fprintf(&b, `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="%s" xml:lang="%s">`+"\n", esc(lang), esc(lang))
	fmt.Fprintf(&b, `  <head><meta charset="UTF-8"/><title>%s</title></head>`+"\n", esc(title))
	b.WriteString(`  <body>` + "\n")
	b.WriteString(`    <nav epub:type="toc" id="toc">` + "\n")
	fmt.Fprintf(&b, `      <h1>%s</h1>`+"\n", esc(title))
	b.WriteString(`      <ol>` + "\n")
	for _, e := range toc {
		fmt.Fprintf(&b, `        <li><a href="%s">%s</a></li>`+"\n", esc(e.fileName), esc(e.title))
	}
	b.WriteString(`      </ol>` + "\n")
	b.WriteString(`    </nav>` + "\n")
	b.WriteString(`  </body>` + "\n")
	b.WriteString(`</html>` + "\n")
	return b.String()
}

func buildTOCNCX(id, title string, toc []tocEntry) string {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	b.WriteString(`<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">` + "\n")
	b.WriteString(`  <head>` + "\n")
	fmt.Fprintf(&b, `    <meta name="dtb:uid" content="%s"/>`+"\n", esc(id))
	b.WriteString(`    <meta name="dtb:depth" content="1"/>` + "\n")
	b.WriteString(`    <meta name="dtb:totalPageCount" content="0"/>` + "\n")
	b.WriteString(`    <meta name="dtb:maxPageNumber" content="0"/>` + "\n")
	b.WriteString(`  </head>` + "\n")
	fmt.Fprintf(&b, `  <docTitle><text>%s</text></docTitle>`+"\n", esc(title))
	b.WriteString(`  <navMap>` + "\n")
	for i, e := range toc {
		fmt.Fprintf(&b, `    <navPoint id="navPoint-%d" playOrder="%d">`+"\n", i+1, i+1)
		fmt.Fprintf(&b, `      <navLabel><text>%s</text></navLabel>`+"\n", esc(e.title))
		fmt.Fprintf(&b, `      <content src="%s"/>`+"\n", esc(e.fileName))
		b.WriteString(`    </navPoint>` + "\n")
	}
	b.WriteString(`  </navMap>` + "\n")
	b.WriteString(`</ncx>` + "\n")
	return b.String()
}

func buildPageXHTML(bookTitle, lang string, p flatPage) string {
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:svg="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" lang="%s" xml:lang="%s">
  <head>
    <meta charset="UTF-8"/>
    <title>%s - Página %d</title>
    <meta name="viewport" content="width=%d, height=%d"/>
    <link rel="stylesheet" type="text/css" href="../style.css"/>
  </head>
  <body>
    <div class="page">
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="100%%" height="100%%" viewBox="0 0 %d %d" preserveAspectRatio="xMidYMid meet">
        <image width="%d" height="%d" xlink:href="../%s"/>
      </svg>
    </div>
  </body>
</html>
`, esc(lang), esc(lang), esc(bookTitle), p.index, p.width, p.height, p.width, p.height, p.width, p.height, esc(p.imgName))
}
