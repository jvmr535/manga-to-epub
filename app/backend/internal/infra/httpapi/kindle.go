package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"manga-to-epub/internal/domain"
	"manga-to-epub/internal/infra/kindle"
	"manga-to-epub/internal/usecase"
)

func (s *Server) kindleFiles(w http.ResponseWriter, r *http.Request) {
	author := r.URL.Query().Get("author")
	workName := r.URL.Query().Get("workName")
	items, err := usecase.ListWorkEPUBs(s.deps.Settings.DownloadDir(), author, workName)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if items == nil {
		items = []domain.KindleFileItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": items})
}

func (s *Server) getKindleSMTP(w http.ResponseWriter, _ *http.Request) {
	if s.deps.KindleRemote == nil {
		writeError(w, http.StatusNotImplemented, "kindle remote not enabled")
		return
	}
	writeJSON(w, http.StatusOK, s.deps.KindleRemote.Status())
}

func (s *Server) putKindleSMTP(w http.ResponseWriter, r *http.Request) {
	if s.deps.KindleRemote == nil {
		writeError(w, http.StatusNotImplemented, "kindle remote not enabled")
		return
	}
	var body struct {
		domain.KindleSMTPConfig
		Password      string `json:"password"`
		ClearPassword bool   `json:"clearPassword"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	status, err := s.deps.KindleRemote.SaveConfig(body.KindleSMTPConfig, body.Password, body.ClearPassword)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) testKindleSMTP(w http.ResponseWriter, r *http.Request) {
	if s.deps.KindleRemote == nil {
		writeError(w, http.StatusNotImplemented, "kindle remote not enabled")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	var body struct {
		domain.KindleSMTPConfig
		Password string `json:"password"`
	}
	var err error
	if r.ContentLength > 0 {
		if decErr := json.NewDecoder(r.Body).Decode(&body); decErr == nil &&
			(body.KindleEmail != "" || body.FromEmail != "" || body.SMTPHost != "") {
			err = s.deps.KindleRemote.TestWithConfig(ctx, body.KindleSMTPConfig, body.Password)
		} else {
			err = s.deps.KindleRemote.TestConnection(ctx)
		}
	} else {
		err = s.deps.KindleRemote.TestConnection(ctx)
	}
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) sendKindleRemote(w http.ResponseWriter, r *http.Request) {
	if s.deps.KindleRemote == nil {
		writeError(w, http.StatusNotImplemented, "kindle remote not enabled")
		return
	}
	var req domain.KindleSendRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	results, err := s.deps.KindleRemote.SendFiles(ctx, req)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, domain.ErrKindleNotConfigured) {
			code = http.StatusPreconditionRequired
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (s *Server) kindleUSBDevices(w http.ResponseWriter, r *http.Request) {
	if s.deps.KindleUSB == nil {
		writeError(w, http.StatusNotImplemented, "kindle usb not enabled")
		return
	}
	devices, err := s.deps.KindleUSB.Devices(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if devices == nil {
		devices = []domain.KindleDevice{}
	}
	converters := s.deps.KindleUSB.Converters(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"devices":    devices,
		"converters": converters,
	})
}

func (s *Server) getKindleUSBConfig(w http.ResponseWriter, _ *http.Request) {
	if s.deps.KindleUSB == nil {
		writeError(w, http.StatusNotImplemented, "kindle usb not enabled")
		return
	}
	writeJSON(w, http.StatusOK, s.deps.KindleUSB.Config())
}

func (s *Server) putKindleUSBConfig(w http.ResponseWriter, r *http.Request) {
	if s.deps.KindleUSB == nil {
		writeError(w, http.StatusNotImplemented, "kindle usb not enabled")
		return
	}
	var cfg domain.KindleUSBConfig
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	saved, err := s.deps.KindleUSB.SaveConfig(cfg)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) sendKindleUSB(w http.ResponseWriter, r *http.Request) {
	if s.deps.KindleUSB == nil {
		writeError(w, http.StatusNotImplemented, "kindle usb not enabled")
		return
	}
	var req domain.KindleUSBTransferRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()
	results, err := s.deps.KindleUSB.Transfer(ctx, req)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, domain.ErrKindleNotConnected) || errors.Is(err, domain.ErrKindleConverterMissing) {
			code = http.StatusPreconditionRequired
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (s *Server) revealKindleFile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	safePath, err := usecase.ResolveSafePath(s.deps.Settings.DownloadDir(), body.Path)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := kindle.RevealInFileManager(safePath); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
