// Package mangadex implements domain.Source against the official, public
// MangaDex REST API (https://api.mangadex.org) using plain net/http — no browser,
// no cookies, no Cloudflare, no Keychain popup, and no captchas.
package mangadex

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"meumanga/internal/domain"
)

const (
	// SourceID is the registry id of this adapter.
	SourceID = "mangadex"
	// APIHost is the official MangaDex API hostname.
	APIHost = "api.mangadex.org"

	defaultAPIBase     = "https://api.mangadex.org"
	defaultUploadsBase = "https://uploads.mangadex.org"
	defaultSiteBase    = "https://mangadex.org"
	userAgent          = "meu-manga-epub/1.0 (local Kindle EPUB reader)"
)

// Adapter implements domain.Source for MangaDex.
type Adapter struct {
	http        *http.Client
	apiBase     string
	uploadsBase string
	siteBase    string
}

// New builds a MangaDex adapter backed by a standard HTTP client.
func New() *Adapter {
	return &Adapter{
		http:        &http.Client{Timeout: 30 * time.Second},
		apiBase:     defaultAPIBase,
		uploadsBase: defaultUploadsBase,
		siteBase:    defaultSiteBase,
	}
}

// Info identifies the source.
func (a *Adapter) Info() domain.SourceInfo {
	return domain.SourceInfo{ID: SourceID, Name: "MangaDex"}
}

// Search queries MangaDex by title and returns normalized manga entries.
func (a *Adapter) Search(ctx context.Context, query string) ([]domain.Manga, error) {
	lang := domain.LangFromContext(ctx)
	q := url.Values{}
	q.Set("title", query)
	q.Set("limit", "20")
	q.Set("order[relevance]", "desc")
	q.Add("includes[]", "cover_art")
	q.Add("includes[]", "author")
	q.Add("includes[]", "artist")
	if lang == "en" {
		q.Add("availableTranslatedLanguage[]", "en")
	} else {
		q.Add("availableTranslatedLanguage[]", "pt-br")
	}
	for _, r := range []string{"safe", "suggestive", "erotica"} {
		q.Add("contentRating[]", r)
	}

	var resp mangaListResp
	if err := a.getJSON(ctx, a.apiBase+"/manga?"+q.Encode(), &resp); err != nil {
		return nil, err
	}

	out := make([]domain.Manga, 0, len(resp.Data))
	for _, item := range resp.Data {
		m := a.toDomainManga(item)
		if lang == "en" && m.TitleEN != "" {
			m.Title = m.TitleEN
			m.Language = "en"
		}
		out = append(out, m)
	}
	return out, nil
}

// Chapters fetches manga metadata and all available chapters for the requested
// language ("pt-br" or "en"). When "pt-br" has no chapters, it falls back to "en".
func (a *Adapter) Chapters(ctx context.Context, slug string) (domain.ChapterList, error) {
	prefLang := domain.LangFromContext(ctx)
	var mResp mangaSingleResp
	mq := url.Values{}
	mq.Add("includes[]", "cover_art")
	mq.Add("includes[]", "author")
	mq.Add("includes[]", "artist")
	if err := a.getJSON(ctx, a.apiBase+"/manga/"+url.PathEscape(slug)+"?"+mq.Encode(), &mResp); err != nil {
		return domain.ChapterList{}, err
	}
	manga := a.toDomainManga(mResp.Data)

	chapters, err := a.fetchFeed(ctx, slug, prefLang)
	if err != nil {
		return domain.ChapterList{}, err
	}
	usedLang := prefLang
	if len(chapters) == 0 && prefLang == "pt-br" {
		// Fallback to English if no pt-br translation exists on MangaDex.
		chapters, err = a.fetchFeed(ctx, slug, "en")
		if err != nil {
			return domain.ChapterList{}, err
		}
		if len(chapters) > 0 {
			usedLang = "en"
		}
	}
	if usedLang == "en" {
		manga.Language = "en"
		if manga.TitleEN != "" {
			manga.Title = manga.TitleEN
		}
	} else {
		manga.Language = "pt-BR"
	}
	return domain.ChapterList{Manga: manga, Chapters: chapters}, nil
}

func (a *Adapter) fetchFeed(ctx context.Context, mangaID, lang string) ([]domain.Chapter, error) {
	const limit = 100
	var all []feedItem

	for offset := 0; ; offset += limit {
		q := url.Values{}
		q.Add("translatedLanguage[]", lang)
		q.Set("order[volume]", "asc")
		q.Set("order[chapter]", "asc")
		q.Set("limit", strconv.Itoa(limit))
		q.Set("offset", strconv.Itoa(offset))
		q.Add("includes[]", "scanlation_group")
		for _, r := range []string{"safe", "suggestive", "erotica"} {
			q.Add("contentRating[]", r)
		}

		var resp feedResp
		if err := a.getJSON(ctx, a.apiBase+"/manga/"+url.PathEscape(mangaID)+"/feed?"+q.Encode(), &resp); err != nil {
			return nil, err
		}
		all = append(all, resp.Data...)
		if offset+len(resp.Data) >= resp.Total || len(resp.Data) == 0 {
			break
		}
	}

	// Deduplicate chapters with the same number (keep the one with the most pages).
	bestByNum := map[string]feedItem{}
	order := []string{}
	for _, it := range all {
		if it.Attributes.ExternalURL != "" || it.Attributes.IsUnavailable || it.Attributes.Pages == 0 {
			continue
		}
		num := strings.TrimSpace(it.Attributes.Chapter)
		if num == "" {
			num = "0"
		}
		prev, exists := bestByNum[num]
		if !exists {
			bestByNum[num] = it
			order = append(order, num)
			continue
		}
		if it.Attributes.Pages > prev.Attributes.Pages {
			bestByNum[num] = it
		}
	}

	out := make([]domain.Chapter, 0, len(order))
	for _, num := range order {
		it := bestByNum[num]
		vol := strings.TrimSpace(it.Attributes.Volume)
		volLabel := ""
		if vol != "" {
			volLabel = "Volume " + vol
		}
		date := it.Attributes.PublishAt
		if len(date) >= 10 {
			date = date[:10]
		}
		title := strings.TrimSpace(it.Attributes.Title)
		if lang == "en" && title == "" {
			title = "(EN)"
		}
		out = append(out, domain.Chapter{
			ID:     it.ID,
			Number: num,
			Title:  title,
			URL:    a.siteBase + "/chapter/" + it.ID,
			Date:   date,
			Volume: volLabel,
		})
	}

	sort.SliceStable(out, func(i, j int) bool {
		return parseNum(out[i].Number) < parseNum(out[j].Number)
	})
	return out, nil
}

// DownloadChapter fetches the at-home server manifest for ch.ID and downloads
// pages concurrently (up to 4 workers) while preserving exact page numbers.
// Calls to sink are serialized so callers do not need to be thread-safe.
func (a *Adapter) DownloadChapter(ctx context.Context, ch domain.Chapter, sink domain.PageSink) error {
	var home atHomeResp
	if err := a.getJSON(ctx, a.apiBase+"/at-home/server/"+url.PathEscape(ch.ID), &home); err != nil {
		return fmt.Errorf("mangadex at-home %s: %w", ch.Number, err)
	}
	files := home.Chapter.Data
	subdir := "/data/"
	if len(files) == 0 && len(home.Chapter.DataSaver) > 0 {
		files = home.Chapter.DataSaver
		subdir = "/data-saver/"
	}
	if len(files) == 0 {
		return domain.ErrNoPages
	}
	base := strings.TrimRight(home.BaseURL, "/")
	total := len(files)

	const pageWorkers = 2
	workers := pageWorkers
	if total < workers {
		workers = total
	}

	dlCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan int, total)
	for i := 0; i < total; i++ {
		jobs <- i
	}
	close(jobs)

	var (
		wg       sync.WaitGroup
		sinkMu   sync.Mutex
		errMu    sync.Mutex
		firstErr error
	)
	setErr := func(err error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = err
			cancel()
		}
		errMu.Unlock()
	}

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				if dlCtx.Err() != nil {
					return
				}
				fname := files[i]
				imgURL := base + subdir + home.Chapter.Hash + "/" + fname
				data, err := a.getBytesWithRetry(dlCtx, imgURL, 3)
				if err != nil {
					setErr(fmt.Errorf("página %d/%d: %w", i+1, total, err))
					return
				}
				ext := strings.ToLower(path.Ext(fname))
				if ext == "" {
					ext = ".jpg"
				}
				sinkMu.Lock()
				err = sink(domain.Page{
					Index: i + 1,
					Total: total,
					Name:  fmt.Sprintf("%03d%s", i+1, ext),
					Data:  data,
				})
				sinkMu.Unlock()
				if err != nil {
					setErr(err)
					return
				}
			}
		}()
	}
	wg.Wait()
	return firstErr
}

func (a *Adapter) getJSON(ctx context.Context, u string, dst any) error {
	data, err := a.getBytesWithRetry(ctx, u, 3)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, dst); err != nil {
		return fmt.Errorf("mangadex decode: %w", err)
	}
	return nil
}

func (a *Adapter) getBytesWithRetry(ctx context.Context, u string, attempts int) ([]byte, error) {
	var lastErr error
	for i := 0; i < attempts; i++ {
		if i > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(i) * 800 * time.Millisecond):
			}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Accept", "*/*")

		resp, err := a.http.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		body, rerr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if rerr != nil {
			lastErr = rerr
			continue
		}
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
			lastErr = fmt.Errorf("HTTP %d em %s", resp.StatusCode, u)
			continue
		}
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("HTTP %d em %s", resp.StatusCode, u)
		}
		return body, nil
	}
	return nil, lastErr
}

func (a *Adapter) toDomainManga(item mangaItem) domain.Manga {
	title := pickLocalized(item.Attributes.Title)
	titleEN := pickEnglishTitle(item.Attributes.Title, item.Attributes.AltTitles, title)
	desc := pickLocalized(item.Attributes.Description)
	if desc == "Sem título" {
		desc = ""
	}
	coverFile := ""
	var authors, artists []string
	seenAuthor, seenArtist := map[string]bool{}, map[string]bool{}
	for _, rel := range item.Relationships {
		switch rel.Type {
		case "cover_art":
			if coverFile == "" && rel.Attributes.FileName != "" {
				coverFile = rel.Attributes.FileName
			}
		case "author":
			name := strings.TrimSpace(rel.Attributes.Name)
			if name != "" && !seenAuthor[name] {
				seenAuthor[name] = true
				authors = append(authors, name)
			}
		case "artist":
			name := strings.TrimSpace(rel.Attributes.Name)
			if name != "" && !seenArtist[name] {
				seenArtist[name] = true
				artists = append(artists, name)
			}
		}
	}
	var tags []string
	seenTag := map[string]bool{}
	for _, t := range item.Attributes.Tags {
		name := strings.TrimSpace(t.Attributes.Name["pt-br"])
		if name == "" {
			name = strings.TrimSpace(t.Attributes.Name["en"])
		}
		if name != "" && !seenTag[name] {
			seenTag[name] = true
			tags = append(tags, name)
		}
	}
	thumb := ""
	if coverFile != "" {
		thumb = fmt.Sprintf("%s/covers/%s/%s.256.jpg", a.uploadsBase, item.ID, coverFile)
	}
	return domain.Manga{
		Source:      SourceID,
		MangaID:     item.ID,
		Slug:        item.ID,
		Title:       title,
		ThumbURL:    thumb,
		Status:      translateStatus(item.Attributes.Status),
		Demographic: capitalize(item.Attributes.PublicationDemographic),
		Year:        item.Attributes.Year,
		URL:         a.siteBase + "/title/" + item.ID,
		Authors:     authors,
		Artists:     artists,
		Description: desc,
		Tags:        tags,
		Publisher:   "MangaDex",
		Language:    "pt-BR",
		TitleEN:     titleEN,
	}
}

func pickEnglishTitle(title map[string]string, altTitles []map[string]string, fallback string) string {
	if v := strings.TrimSpace(title["en"]); v != "" {
		return v
	}
	for _, alt := range altTitles {
		if v := strings.TrimSpace(alt["en"]); v != "" {
			return v
		}
	}
	return fallback
}

func pickLocalized(m map[string]string) string {
	for _, k := range []string{"pt-br", "en", "ja-ro", "ja"} {
		if v := strings.TrimSpace(m[k]); v != "" {
			return v
		}
	}
	for _, v := range m {
		if v = strings.TrimSpace(v); v != "" {
			return v
		}
	}
	return "Sem título"
}

func translateStatus(s string) string {
	switch strings.ToLower(s) {
	case "ongoing":
		return "Em andamento"
	case "completed":
		return "Finalizado"
	case "hiatus":
		return "Hiato"
	case "cancelled":
		return "Cancelado"
	default:
		return s
	}
}

func capitalize(s string) string {
	if s == "" {
		return ""
	}
	return strings.ToUpper(s[:1]) + strings.ToLower(s[1:])
}

func parseNum(s string) float64 {
	f, _ := strconv.ParseFloat(strings.TrimSpace(s), 64)
	return f
}

// ── JSON DTOs ─────────────────────────────────────────────────────────────────

type mangaListResp struct {
	Data []mangaItem `json:"data"`
}

type mangaSingleResp struct {
	Data mangaItem `json:"data"`
}

type mangaItem struct {
	ID         string `json:"id"`
	Attributes struct {
		Title                  map[string]string   `json:"title"`
		AltTitles              []map[string]string `json:"altTitles"`
		Description            map[string]string `json:"description"`
		Status                 string            `json:"status"`
		PublicationDemographic string            `json:"publicationDemographic"`
		Year                   int               `json:"year"`
		Tags                   []struct {
			Attributes struct {
				Name map[string]string `json:"name"`
			} `json:"attributes"`
		} `json:"tags"`
	} `json:"attributes"`
	Relationships []struct {
		Type       string `json:"type"`
		Attributes struct {
			FileName string `json:"fileName"`
			Name     string `json:"name"`
		} `json:"attributes"`
	} `json:"relationships"`
}

type feedResp struct {
	Data  []feedItem `json:"data"`
	Total int        `json:"total"`
}

type feedItem struct {
	ID         string `json:"id"`
	Attributes struct {
		Volume        string `json:"volume"`
		Chapter       string `json:"chapter"`
		Title         string `json:"title"`
		ExternalURL   string `json:"externalUrl"`
		IsUnavailable bool   `json:"isUnavailable"`
		PublishAt     string `json:"publishAt"`
		Pages         int    `json:"pages"`
	} `json:"attributes"`
}

type atHomeResp struct {
	BaseURL string `json:"baseUrl"`
	Chapter struct {
		Hash      string   `json:"hash"`
		Data      []string `json:"data"`
		DataSaver []string `json:"dataSaver"`
	} `json:"chapter"`
}
