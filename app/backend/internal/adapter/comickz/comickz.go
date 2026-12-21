// Package comickz implements domain.Source against the ComickZ website/API
// (https://comickz.co.uk) using plain net/http.
//
// Search uses GET /api/search?q=<query>&limit=50.
// Manga metadata (authors, artists, genres, description, cover) is parsed from
// the embedded <script type="application/json" id="comic-data"> tag on
// GET /comic/<slug>.
// Chapter listing uses GET /api/comics/<slug>/chapter-list (paginated).
// Chapter downloads call GET /api/comics/<slug>/<hid>-chapter-<chap>-<lang>/download
// with an Authorization: Bearer <token> header supplied by tokenFn; the endpoint
// returns a JSON payload with direct image URLs (or, as a fallback, a ZIP archive).
package comickz

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"manga-to-epub/internal/domain"
)

const (
	// SourceID is the registry id of this adapter.
	SourceID = "comickz"
	// SiteHost is the ComickZ hostname.
	SiteHost = "comickz.co.uk"

	defaultBase = "https://comickz.co.uk"
	userAgent   = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

// ErrTokenMissing is returned when a ComickZ download is requested without a token configured.
var ErrTokenMissing = errors.New("token do ComickZ não configurado — configure em Fontes / ComickZ (ou MM_COMICKZ_TOKEN)")

// ErrTokenUnauthorized is returned when ComickZ rejects the token (HTTP 401/403).
var ErrTokenUnauthorized = errors.New("token do ComickZ inválido ou expirado — atualize seu token")

var comicDataRe = regexp.MustCompile(`(?s)<script[^>]+id=["']comic-data["'][^>]*>(.*?)</script>`)

// Adapter implements domain.Source for ComickZ.
type Adapter struct {
	http    *http.Client
	baseURL string
	tokenFn func() string
}

// New builds a ComickZ adapter. tokenFn is called on each download so users can
// update their token in SQLite/UI without restarting the server.
func New(tokenFn func() string) *Adapter {
	return &Adapter{
		http:    &http.Client{Timeout: 45 * time.Second},
		baseURL: defaultBase,
		tokenFn: tokenFn,
	}
}

// Info identifies the source.
func (a *Adapter) Info() domain.SourceInfo {
	return domain.SourceInfo{ID: SourceID, Name: "ComickZ"}
}

// Search queries ComickZ by title and filters results that expose the requested
// language ("pt-br" or "en") when lang_list is present.
func (a *Adapter) Search(ctx context.Context, query string) ([]domain.Manga, error) {
	lang := domain.LangFromContext(ctx)
	q := url.Values{}
	q.Set("q", query)
	q.Set("limit", "40")

	var resp searchResp
	if err := a.getJSON(ctx, a.baseURL+"/api/search?"+q.Encode(), "", &resp); err != nil {
		return nil, err
	}

	matched := make([]domain.Manga, 0)
	all := make([]domain.Manga, 0)
	for _, it := range resp.Data {
		m := a.searchItemToManga(it, lang)
		all = append(all, m)
		if langListContains(it.LangList, lang) {
			matched = append(matched, m)
		}
	}
	// Prefer works explicitly tagged with the requested language; if none match,
	// return all search results so the user can still inspect them.
	if len(matched) > 0 {
		if len(matched) > 20 {
			matched = matched[:20]
		}
		return matched, nil
	}
	if len(all) > 20 {
		all = all[:20]
	}
	return all, nil
}

// Chapters fetches manga metadata from /comic/<slug> and all paginated chapters
// from /api/comics/<slug>/chapter-list for the requested language.
// If "pt-br" returns 0 chapters, it falls back to "en".
func (a *Adapter) Chapters(ctx context.Context, slug string) (domain.ChapterList, error) {
	prefLang := domain.LangFromContext(ctx)
	manga, err := a.fetchMangaDetail(ctx, slug)
	if err != nil {
		// Keep going with a minimal Manga stub if the HTML detail page fails.
		manga = domain.Manga{
			Source: SourceID,
			Slug:   slug,
			Title:  slug,
			URL:    a.baseURL + "/comic/" + url.PathEscape(slug),
		}
	}

	chapters, err := a.fetchChapters(ctx, slug, prefLang)
	if err != nil {
		return domain.ChapterList{}, err
	}
	usedLang := prefLang
	if len(chapters) == 0 && prefLang == "pt-br" {
		chapters, err = a.fetchChapters(ctx, slug, "en")
		if err != nil {
			return domain.ChapterList{}, err
		}
		if len(chapters) > 0 {
			usedLang = "en"
		}
	}
	manga.Language = usedLang
	if manga.Title == "" {
		manga.Title = slug
	}
	return domain.ChapterList{Manga: manga, Chapters: chapters}, nil
}

// DownloadChapter calls the ComickZ download endpoint and streams every page to
// sink in order. Supports both the JSON image list format and a ZIP fallback.
func (a *Adapter) DownloadChapter(ctx context.Context, ch domain.Chapter, sink domain.PageSink) error {
	var token string
	if a.tokenFn != nil {
		token = strings.TrimSpace(a.tokenFn())
	}
	if token == "" {
		return ErrTokenMissing
	}

	dlURL := ch.URL
	if !strings.HasPrefix(dlURL, "http") {
		return fmt.Errorf("comickz: URL de download inválida para o capítulo %s", ch.Number)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dlURL, nil)
	if err != nil {
		return err
	}
	a.setHeaders(req, token)

	resp, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return ErrTokenUnauthorized
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return fmt.Errorf("comickz download status 429")
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("comickz download status %d", resp.StatusCode)
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/zip") || strings.Contains(ct, "application/octet-stream") {
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			return err
		}
		if bytes.HasPrefix(body, []byte("PK\x03\x04")) {
			return extractZipPages(body, sink)
		}
		return a.downloadFromJSON(ctx, body, sink)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if bytes.HasPrefix(body, []byte("PK\x03\x04")) {
		return extractZipPages(body, sink)
	}
	return a.downloadFromJSON(ctx, body, sink)
}

func (a *Adapter) downloadFromJSON(ctx context.Context, body []byte, sink domain.PageSink) error {
	var dl downloadResp
	if err := json.Unmarshal(body, &dl); err != nil {
		return fmt.Errorf("comickz: resposta de download inválida: %w", err)
	}
	total := len(dl.Images)
	if total == 0 {
		return fmt.Errorf("comickz: nenhuma imagem encontrada para o capítulo")
	}

	type idxImg struct {
		idx  int
		item downloadImage
	}
	jobs := make(chan idxImg, total)
	for i, img := range dl.Images {
		jobs <- idxImg{idx: i, item: img}
	}
	close(jobs)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	const workers = 2
	var (
		wg       sync.WaitGroup
		sinkMu   sync.Mutex
		errOnce  sync.Once
		firstErr error
	)
	setErr := func(err error) {
		if err == nil {
			return
		}
		errOnce.Do(func() {
			firstErr = err
			cancel()
		})
	}

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				if ctx.Err() != nil {
					return
				}
				data, err := a.fetchBytes(ctx, j.item.URL)
				if err != nil {
					setErr(fmt.Errorf("page %d: %w", j.idx+1, err))
					return
				}
				ext := strings.ToLower(path.Ext(j.item.Key))
				if ext == "" {
					ext = strings.ToLower(path.Ext(j.item.URL))
				}
				if ext == "" || len(ext) > 5 {
					ext = ".webp"
				}
				name := fmt.Sprintf("%03d%s", j.idx+1, ext)

				sinkMu.Lock()
				serr := sink(domain.Page{Index: j.idx + 1, Total: total, Name: name, Data: data})
				sinkMu.Unlock()
				if serr != nil {
					setErr(serr)
					return
				}
			}
		}()
	}
	wg.Wait()
	return firstErr
}

func extractZipPages(zipData []byte, sink domain.PageSink) error {
	zr, err := zip.NewReader(bytes.NewReader(zipData), int64(len(zipData)))
	if err != nil {
		return fmt.Errorf("comickz: falha ao abrir zip: %w", err)
	}
	var imgFiles []*zip.File
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		ext := strings.ToLower(path.Ext(f.Name))
		switch ext {
		case ".jpg", ".jpeg", ".png", ".webp", ".avif":
			imgFiles = append(imgFiles, f)
		}
	}
	sort.Slice(imgFiles, func(i, j int) bool {
		return imgFiles[i].Name < imgFiles[j].Name
	})
	total := len(imgFiles)
	if total == 0 {
		return fmt.Errorf("comickz: zip sem imagens válidas")
	}
	for i, f := range imgFiles {
		rc, err := f.Open()
		if err != nil {
			return err
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			return err
		}
		ext := strings.ToLower(path.Ext(f.Name))
		name := fmt.Sprintf("%03d%s", i+1, ext)
		if err := sink(domain.Page{Index: i + 1, Total: total, Name: name, Data: data}); err != nil {
			return err
		}
	}
	return nil
}

func (a *Adapter) fetchMangaDetail(ctx context.Context, slug string) (domain.Manga, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.baseURL+"/comic/"+url.PathEscape(slug), nil)
	if err != nil {
		return domain.Manga{}, err
	}
	a.setHeaders(req, "")
	req.Header.Set("Accept", "text/html,application/xhtml+xml")

	resp, err := a.http.Do(req)
	if err != nil {
		return domain.Manga{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return domain.Manga{}, fmt.Errorf("comickz detail status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return domain.Manga{}, err
	}
	m := comicDataRe.FindSubmatch(body)
	if len(m) < 2 {
		return domain.Manga{}, fmt.Errorf("comickz: comic-data não encontrado")
	}
	var cd comicDataJSON
	if err := json.Unmarshal(m[1], &cd); err != nil {
		return domain.Manga{}, err
	}
	var authors, artists, tags []string
	for _, au := range cd.Authors {
		if au.Name != "" {
			authors = append(authors, au.Name)
		}
	}
	for _, ar := range cd.Artists {
		if ar.Name != "" {
			artists = append(artists, ar.Name)
		}
	}
	for _, g := range cd.MDComicMDGenres {
		if g.MDGenres.Name != "" {
			tags = append(tags, g.MDGenres.Name)
		}
	}
	desc := strings.TrimSpace(cd.Desc)
	if desc == "" {
		desc = strings.TrimSpace(cd.Parsed)
	}
	rating := ""
	if cd.BayesianRating != "" && cd.BayesianRating != "0.00" {
		rating = cd.BayesianRating
	}
	manga := domain.Manga{
		Source:      SourceID,
		MangaID:     cd.HID,
		Slug:        slug,
		Title:       cd.Title,
		TitleEN:     cd.Title,
		ThumbURL:    cd.DefaultThumbnail,
		Rating:      rating,
		Status:      mapStatus(cd.Status),
		Demographic: cd.DemographicName,
		Year:        cd.Year,
		URL:         a.baseURL + "/comic/" + url.PathEscape(slug),
		Authors:     authors,
		Artists:     artists,
		Description: desc,
		Tags:        tags,
	}
	if cd.Slug != "" {
		manga.Slug = cd.Slug
	}
	return manga, nil
}

func (a *Adapter) fetchChapters(ctx context.Context, slug, lang string) ([]domain.Chapter, error) {
	const maxPages = 50
	var all []chapterItem
	for page := 1; page <= maxPages; page++ {
		q := url.Values{}
		q.Set("lang", lang)
		q.Set("chapOrder", "asc")
		q.Add("langSettings[]", "en")
		q.Add("langSettings[]", "pt-br")
		q.Set("page", strconv.Itoa(page))

		endpoint := fmt.Sprintf("%s/api/comics/%s/chapter-list?%s", a.baseURL, url.PathEscape(slug), q.Encode())
		var resp chapterListResp
		if err := a.getJSON(ctx, endpoint, "", &resp); err != nil {
			return nil, err
		}
		if len(resp.Data) == 0 {
			break
		}
		all = append(all, resp.Data...)
		if resp.Pagination.LastPage <= 0 || page >= resp.Pagination.LastPage {
			break
		}
	}

	// Deduplicate by chapter number keeping the entry with the highest up_count (or latest updated_at).
	type scored struct {
		item chapterItem
	}
	best := make(map[string]scored, len(all))
	for _, it := range all {
		num := strings.TrimSpace(it.Chap)
		if num == "" || it.HID == "" {
			continue
		}
		if it.Lang != "" && !strings.EqualFold(it.Lang, lang) {
			continue
		}
		cur, exists := best[num]
		if !exists || it.UpCount > cur.item.UpCount || (it.UpCount == cur.item.UpCount && it.UpdatedAt > cur.item.UpdatedAt) {
			best[num] = scored{item: it}
		}
	}

	out := make([]domain.Chapter, 0, len(best))
	for num, s := range best {
		it := s.item
		chLang := it.Lang
		if chLang == "" {
			chLang = lang
		}
		vol := strings.TrimSpace(it.Vol)
		if vol != "" && !strings.HasPrefix(strings.ToLower(vol), "vol") {
			vol = "Volume " + vol
		}
		date := it.PublishAt
		if date == "" {
			date = it.CreatedAt
		}
		if len(date) >= 10 {
			date = date[:10]
		}
		dlURL := fmt.Sprintf("%s/api/comics/%s/%s-chapter-%s-%s/download",
			a.baseURL,
			url.PathEscape(slug),
			url.PathEscape(it.HID),
			url.PathEscape(num),
			url.PathEscape(chLang),
		)
		out = append(out, domain.Chapter{
			ID:     it.HID,
			Number: num,
			Title:  strings.TrimSpace(it.Title),
			URL:    dlURL,
			Date:   date,
			Volume: vol,
		})
	}

	sort.Slice(out, func(i, j int) bool {
		ni, ei := strconv.ParseFloat(out[i].Number, 64)
		nj, ej := strconv.ParseFloat(out[j].Number, 64)
		if ei == nil && ej == nil && ni != nj {
			return ni < nj
		}
		return out[i].Number < out[j].Number
	})
	return out, nil
}

func (a *Adapter) searchItemToManga(it searchItem, lang string) domain.Manga {
	rating := ""
	if it.BayesianRating != "" && it.BayesianRating != "0.00" {
		rating = it.BayesianRating
	}
	desc := strings.TrimSpace(it.Description)
	if desc == "" {
		desc = strings.TrimSpace(it.ParsedDescription)
	}
	return domain.Manga{
		Source:      SourceID,
		MangaID:     it.HID,
		Slug:        it.Slug,
		Title:       it.Title,
		TitleEN:     it.Title,
		ThumbURL:    it.DefaultThumbnail,
		Rating:      rating,
		Status:      mapStatus(it.Status),
		Year:        it.Year,
		URL:         a.baseURL + "/comic/" + url.PathEscape(it.Slug),
		Description: desc,
		Language:    lang,
	}
}

func (a *Adapter) getJSON(ctx context.Context, rawURL, token string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	a.setHeaders(req, token)

	resp, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		if token != "" {
			return ErrTokenUnauthorized
		}
		return fmt.Errorf("comickz status %d", resp.StatusCode)
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return fmt.Errorf("comickz status 429")
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("comickz status %d", resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func (a *Adapter) fetchBytes(ctx context.Context, rawURL string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", a.baseURL+"/")
	req.Header.Set("Accept", "image/webp,image/avif,image/*,*/*;q=0.8")

	resp, err := a.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

func (a *Adapter) setHeaders(req *http.Request, token string) {
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Referer", a.baseURL+"/")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
}

func langListContains(langList, target string) bool {
	if langList == "" || target == "" {
		return false
	}
	cleaned := strings.Trim(langList, "{}")
	for _, part := range strings.Split(cleaned, ",") {
		if strings.EqualFold(strings.TrimSpace(part), target) {
			return true
		}
	}
	return false
}

func mapStatus(s int) string {
	switch s {
	case 1:
		return "Em andamento"
	case 2:
		return "Completo"
	case 3:
		return "Cancelado"
	case 4:
		return "Hiato"
	default:
		return ""
	}
}

// ── Wire structs ──────────────────────────────────────────────────────────────

type searchResp struct {
	Data []searchItem `json:"data"`
}

type searchItem struct {
	ID                int    `json:"id"`
	HID               string `json:"hid"`
	Title             string `json:"title"`
	Slug              string `json:"slug"`
	Description       string `json:"description"`
	ParsedDescription string `json:"parsed_description"`
	Year              int    `json:"year"`
	Status            int    `json:"status"`
	BayesianRating    string `json:"bayesian_rating"`
	LangList          string `json:"lang_list"`
	DefaultThumbnail  string `json:"default_thumbnail"`
}

type comicDataJSON struct {
	HID              string `json:"hid"`
	Slug             string `json:"slug"`
	Title            string `json:"title"`
	Desc             string `json:"desc"`
	Parsed           string `json:"parsed"`
	Year             int    `json:"year"`
	Status           int    `json:"status"`
	BayesianRating   string `json:"bayesian_rating"`
	DemographicName  string `json:"demographic_name"`
	DefaultThumbnail string `json:"default_thumbnail"`
	Authors          []struct {
		Name string `json:"name"`
	} `json:"authors"`
	Artists []struct {
		Name string `json:"name"`
	} `json:"artists"`
	MDComicMDGenres []struct {
		MDGenres struct {
			Name string `json:"name"`
		} `json:"md_genres"`
	} `json:"md_comic_md_genres"`
}

type chapterListResp struct {
	Data       []chapterItem `json:"data"`
	Pagination struct {
		CurrentPage int `json:"current_page"`
		PerPage     int `json:"per_page"`
		LastPage    int `json:"last_page"`
		Total       int `json:"total"`
	} `json:"pagination"`
}

type chapterItem struct {
	ID        int    `json:"id"`
	HID       string `json:"hid"`
	Chap      string `json:"chap"`
	Title     string `json:"title"`
	Vol       string `json:"vol"`
	Lang      string `json:"lang"`
	PublishAt string `json:"publish_at"`
	UpCount   int    `json:"up_count"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

type downloadResp struct {
	Images []downloadImage `json:"images"`
}

type downloadImage struct {
	Key string `json:"key"`
	URL string `json:"url"`
}
