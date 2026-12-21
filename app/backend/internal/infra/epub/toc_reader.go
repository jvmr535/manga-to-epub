package epub

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"strings"
)

// ReadChapters opens an EPUB archive and returns the ordered chapter titles
// listed in its table of contents (EPUB 3 nav.xhtml, with fallback to EPUB 2
// toc.ncx). Returns an empty slice (and no error) if the file has no TOC entries.
func ReadChapters(path string) ([]string, error) {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, err
	}
	defer zr.Close()

	var navFile, ncxFile *zip.File
	for _, f := range zr.File {
		lower := strings.ToLower(f.Name)
		switch {
		case navFile == nil && strings.HasSuffix(lower, "nav.xhtml"):
			navFile = f
		case ncxFile == nil && strings.HasSuffix(lower, "toc.ncx"):
			ncxFile = f
		}
	}

	if navFile != nil {
		if data, err := readZipFileBytes(navFile); err == nil {
			if chapters := parseNavXHTML(data); len(chapters) > 0 {
				return chapters, nil
			}
		}
	}
	if ncxFile != nil {
		if data, err := readZipFileBytes(ncxFile); err == nil {
			if chapters := parseTOCNCX(data); len(chapters) > 0 {
				return chapters, nil
			}
		}
	}
	return []string{}, nil
}

func readZipFileBytes(f *zip.File) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	// Cap read at 2 MiB to avoid unexpected memory spikes on malformed files.
	return io.ReadAll(io.LimitReader(rc, 2<<20))
}

func parseNavXHTML(data []byte) []string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var chapters []string
	inNav := false
	inAnchor := false
	var buf strings.Builder

	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			name := strings.ToLower(t.Name.Local)
			if name == "nav" {
				// Accept any <nav> if it declares epub:type="toc" or id="toc",
				// or if it is the sole nav element.
				isTOC := false
				hasType := false
				for _, a := range t.Attr {
					al := strings.ToLower(a.Name.Local)
					av := strings.ToLower(strings.TrimSpace(a.Value))
					if al == "type" {
						hasType = true
						if av == "toc" {
							isTOC = true
						}
					}
					if al == "id" && av == "toc" {
						isTOC = true
					}
				}
				if isTOC || !hasType {
					inNav = true
				}
			} else if inNav && name == "a" {
				inAnchor = true
				buf.Reset()
			}
		case xml.CharData:
			if inAnchor {
				buf.Write(t)
			}
		case xml.EndElement:
			name := strings.ToLower(t.Name.Local)
			if name == "a" && inAnchor {
				inAnchor = false
				if title := strings.TrimSpace(buf.String()); title != "" {
					chapters = append(chapters, title)
				}
			} else if name == "nav" && inNav {
				if len(chapters) > 0 {
					return chapters
				}
				inNav = false
			}
		}
	}
	return chapters
}

func parseTOCNCX(data []byte) []string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var chapters []string
	inNavLabel := false
	inText := false
	var buf strings.Builder

	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			name := strings.ToLower(t.Name.Local)
			if name == "navlabel" {
				inNavLabel = true
			} else if inNavLabel && name == "text" {
				inText = true
				buf.Reset()
			}
		case xml.CharData:
			if inText {
				buf.Write(t)
			}
		case xml.EndElement:
			name := strings.ToLower(t.Name.Local)
			if name == "text" && inText {
				inText = false
				if title := strings.TrimSpace(buf.String()); title != "" {
					chapters = append(chapters, title)
				}
			} else if name == "navlabel" {
				inNavLabel = false
			}
		}
	}
	return chapters
}
