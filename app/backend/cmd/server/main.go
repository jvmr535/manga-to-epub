package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"meumanga/internal/adapter/comickz"
	"meumanga/internal/adapter/mangadex"
	"meumanga/internal/adapter/registry"
	"meumanga/internal/config"
	"meumanga/internal/domain"
	"meumanga/internal/infra/dialog"
	"meumanga/internal/infra/httpapi"
	"meumanga/internal/infra/jobstore"
	"meumanga/internal/infra/storage"
	"meumanga/internal/usecase"
)

// openSession implements domain.SessionProvider for public API sources like
// MangaDex that do not require browser cookies, Keychain access, or Cloudflare.
type openSession struct{}

func (openSession) Session(context.Context, string) (domain.Session, error) {
	return domain.Session{
		Cookies:   map[string]string{"cf_clearance": "public-api"},
		UserAgent: "meu-manga-epub/1.0",
	}, nil
}

func main() {
	cfg := config.Load()

	// Fontes suportadas: MangaDex (API pública oficial) e ComickZ (API + token
	// opcional para downloads).
	reg := registry.New()
	reg.Register(mangadex.New())

	store := storage.New(cfg.DownloadDir)
	if err := store.SetRoot(cfg.DownloadDir); err != nil {
		log.Fatalf("download dir: %v", err)
	}

	// histórico persistente (SQLite) — sobrevive a fechar o app
	history, err := jobstore.Open(filepath.Join(cfg.DataDir, "meumanga.db"))
	if err != nil {
		log.Fatalf("job store: %v", err)
	}
	defer history.Close()

	settings := usecase.NewSettings(store, dialog.New(), history)
	settings.RestoreDownloadDir()

	reg.Register(comickz.New(func() string {
		if tok := strings.TrimSpace(settings.ComickzToken()); tok != "" {
			return tok
		}
		return cfg.ComickzToken
	}))

	bus := usecase.NewEventBus()
	library := usecase.NewLibrary(reg)
	downloader := usecase.NewDownloader(reg, store, bus,
		usecase.WithRepo(history),
		usecase.WithChapterDelay(cfg.ChapterDelay),
		usecase.WithRetention(cfg.HistoryRetention))
	epubGen := usecase.NewEpubGenerator(store, func(root string) usecase.EpubStore {
		return storage.New(root)
	}, downloader, storage.Sanitize)
	usecase.WithEpubGenerator(epubGen)(downloader)

	editor := usecase.NewMangaEditor(store, downloader, history)
	folderEditor := usecase.NewFolderEditor(func(root string) usecase.EditStore {
		return storage.New(root)
	}, downloader, history)
	librarySync := usecase.NewLibrarySync(settings.DownloadDir, history)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	// quit: encerra o frontend (dev e produção) e o próprio backend, liberando as portas
	quit := func() {
		go func() {
			time.Sleep(200 * time.Millisecond)
			for _, pat := range []string{"vite dev", "bun run dev", ".output/server"} {
				_ = exec.Command("pkill", "-f", pat).Run()
			}
			if out, err := exec.Command("lsof", "-ti", "tcp:3000").Output(); err == nil {
				for _, pid := range strings.Fields(string(out)) {
					_ = exec.Command("kill", pid).Run()
				}
			}
			stop <- syscall.SIGTERM
		}()
	}

	server := httpapi.New(httpapi.Deps{
		Library:      library,
		Downloads:    downloader,
		Settings:     settings,
		Events:       bus,
		Session:      openSession{},
		Host:         mangadex.APIHost,
		Quit:         quit,
		Files:        store,
		Editor:       editor,
		FolderEditor: folderEditor,
		Epub:         epubGen,
		LibrarySync:  librarySync,
		Mounts:       history,
	})

	srv := &http.Server{Addr: cfg.Addr, Handler: server.Handler()}

	go func() {
		log.Printf("meu-manga backend on %s (fontes: MangaDex, ComickZ | downloads -> %s)", cfg.Addr, store.Root())
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen: %v", err)
		}
	}()

	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	log.Println("bye")
}
