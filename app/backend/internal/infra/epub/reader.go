package epub

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"path"
	"sort"
	"strings"
)

// BookMetadata holds bibliographic metadata extracted from an EPUB OPF file.
type BookMetadata struct {
	Title       string
	Authors     []string
	Artists     []string
	Description string
	Date        string
	Publisher   string
	Subjects    []string
	Language    string
	Direction   string
}

type containerDoc struct {
	Rootfiles []struct {
		FullPath string `xml:"full-path,attr"`
	} `xml:"rootfiles>rootfile"`
}

type opfDoc struct {
	Metadata struct {
		Title       string `xml:"title"`
		Language    string `xml:"language"`
		Description string `xml:"description"`
		Date        string `xml:"date"`
		Publisher   string `xml:"publisher"`
		Subjects    []string `xml:"subject"`
		Creators    []struct {
			ID   string `xml:"id,attr"`
			Name string `xml:",chardata"`
		} `xml:"creator"`
		Metas []struct {
			Refines  string `xml:"refines,attr"`
			Property string `xml:"property,attr"`
			Value    string `xml:",chardata"`
		} `xml:"meta"`
	} `xml:"metadata"`
	Manifest struct {
		Items []struct {
			ID        string `xml:"id,attr"`
			Href      string `xml:"href,attr"`
			MediaType string `xml:"media-type,attr"`
		} `xml:"item"`
	} `xml:"manifest"`
	Spine struct {
		Direction string `xml:"page-progression-direction,attr"`
		Itemrefs  []struct {
			IDRef string `xml:"idref,attr"`
		} `xml:"itemref"`
	} `xml:"spine"`
}

const maxExtractedImageBytes = 32 << 20 // 32 MiB

// ReadPages extracts bibliographic metadata and ordered page images from an EPUB archive.
func ReadPages(filePath string) (BookMetadata, []Page, error) {
	zr, err := zip.OpenReader(filePath)
	if err != nil {
		return BookMetadata{}, nil, fmt.Errorf("epub open: %w", err)
	}
	defer zr.Close()

	files := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		files[path.Clean(strings.ReplaceAll(f.Name, "\\", "/"))] = f
	}

	opfPath := findOPFPath(files, zr.File)
	var meta BookMetadata
	var pages []Page

	if opfPath != "" {
		if opfFile, ok := files[opfPath]; ok {
			if data, err := readZipFileBytes(opfFile); err == nil {
				var opf opfDoc
				if xml.Unmarshal(data, &opf) == nil {
					meta = extractOPFMetadata(opf)
					pages = extractSpinePages(files, opfPath, opf)
				}
			}
		}
	}

	if len(pages) == 0 {
		pages = extractFallbackImages(zr.File)
	}
	if len(pages) == 0 {
		return meta, nil, fmt.Errorf("epub: nenhuma imagem encontrada em %s", filePath)
	}
	return meta, pages, nil
}

func findOPFPath(files map[string]*zip.File, all []*zip.File) string {
	if cf, ok := files["META-INF/container.xml"]; ok {
		if data, err := readZipFileBytes(cf); err == nil {
			var doc containerDoc
			if xml.Unmarshal(data, &doc) == nil {
				for _, rf := range doc.Rootfiles {
					if fp := strings.TrimSpace(rf.FullPath); fp != "" {
						return path.Clean(strings.ReplaceAll(fp, "\\", "/"))
					}
				}
			}
		}
	}
	for _, f := range all {
		if strings.HasSuffix(strings.ToLower(f.Name), ".opf") {
			return path.Clean(strings.ReplaceAll(f.Name, "\\", "/"))
		}
	}
	return ""
}

func extractOPFMetadata(opf opfDoc) BookMetadata {
	roles := map[string]string{}
	for _, m := range opf.Metadata.Metas {
		if m.Property == "role" && strings.HasPrefix(m.Refines, "#") {
			id := strings.TrimPrefix(m.Refines, "#")
			roles[id] = strings.ToLower(strings.TrimSpace(m.Value))
		}
	}
	meta := BookMetadata{
		Title:       strings.TrimSpace(opf.Metadata.Title),
		Description: strings.TrimSpace(opf.Metadata.Description),
		Date:        strings.TrimSpace(opf.Metadata.Date),
		Publisher:   strings.TrimSpace(opf.Metadata.Publisher),
		Language:    strings.TrimSpace(opf.Metadata.Language),
		Direction:   strings.ToLower(strings.TrimSpace(opf.Spine.Direction)),
	}
	for _, s := range opf.Metadata.Subjects {
		if clean := strings.TrimSpace(s); clean != "" {
			meta.Subjects = append(meta.Subjects, clean)
		}
	}
	for _, c := range opf.Metadata.Creators {
		name := strings.TrimSpace(c.Name)
		if name == "" {
			continue
		}
		if roles[c.ID] == "ill" {
			meta.Artists = append(meta.Artists, name)
		} else {
			meta.Authors = append(meta.Authors, name)
		}
	}
	return meta
}

type manifestEntry struct {
	href      string
	mediaType string
}

func extractSpinePages(files map[string]*zip.File, opfPath string, opf opfDoc) []Page {
	opfDir := path.Dir(opfPath)
	manifest := make(map[string]manifestEntry, len(opf.Manifest.Items))
	for _, item := range opf.Manifest.Items {
		manifest[item.ID] = manifestEntry{
			href:      strings.TrimSpace(item.Href),
			mediaType: strings.ToLower(strings.TrimSpace(item.MediaType)),
		}
	}

	var pages []Page
	for _, ref := range opf.Spine.Itemrefs {
		entry, ok := manifest[ref.IDRef]
		if !ok || entry.href == "" {
			continue
		}
		itemPath := path.Clean(path.Join(opfDir, entry.href))
		zf, ok := files[itemPath]
		if !ok {
			continue
		}
		if strings.HasPrefix(entry.mediaType, "image/") || isImageExt(itemPath) {
			if data, err := readZipImageBytes(zf); err == nil && len(data) > 0 {
				pages = append(pages, Page{Name: path.Base(itemPath), Data: data})
			}
			continue
		}
		// XHTML/HTML spine document -> locate referenced image(s).
		if strings.Contains(entry.mediaType, "html") || strings.HasSuffix(strings.ToLower(itemPath), ".xhtml") || strings.HasSuffix(strings.ToLower(itemPath), ".html") {
			xhtmlData, err := readZipFileBytes(zf)
			if err != nil {
				continue
			}
			imgHrefs := parseImageRefs(xhtmlData)
			itemDir := path.Dir(itemPath)
			for _, href := range imgHrefs {
				imgPath := path.Clean(path.Join(itemDir, href))
				imgFile, ok := files[imgPath]
				if !ok {
					continue
				}
				if data, err := readZipImageBytes(imgFile); err == nil && len(data) > 0 {
					pages = append(pages, Page{Name: path.Base(imgPath), Data: data})
				}
			}
		}
	}
	return pages
}

func parseImageRefs(data []byte) []string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var refs []string
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		local := strings.ToLower(se.Name.Local)
		if local == "img" {
			for _, a := range se.Attr {
				if strings.ToLower(a.Name.Local) == "src" {
					if v := strings.TrimSpace(a.Value); v != "" {
						refs = append(refs, v)
					}
				}
			}
		} else if local == "image" {
			for _, a := range se.Attr {
				if strings.ToLower(a.Name.Local) == "href" {
					if v := strings.TrimSpace(a.Value); v != "" {
						refs = append(refs, v)
					}
				}
			}
		}
	}
	return refs
}

func extractFallbackImages(all []*zip.File) []Page {
	var imgs []*zip.File
	for _, f := range all {
		if f.FileInfo().IsDir() {
			continue
		}
		if isImageExt(f.Name) {
			imgs = append(imgs, f)
		}
	}
	sort.Slice(imgs, func(i, j int) bool {
		return imgs[i].Name < imgs[j].Name
	})
	var pages []Page
	for _, f := range imgs {
		if data, err := readZipImageBytes(f); err == nil && len(data) > 0 {
			pages = append(pages, Page{Name: path.Base(f.Name), Data: data})
		}
	}
	return pages
}

func isImageExt(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return ext == ".jpg" || ext == ".jpeg" || ext == ".png" || ext == ".webp" || ext == ".gif"
}

func readZipImageBytes(f *zip.File) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(io.LimitReader(rc, maxExtractedImageBytes))
}
