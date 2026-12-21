package kindle

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"mime"
	"mime/multipart"
	"net"
	"net/smtp"
	"net/textproto"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"manga-to-epub/internal/domain"
)

// SMTPSender delivers EPUB attachments over SMTP using the Go stdlib.
type SMTPSender struct{}

// NewSMTPSender creates a new SMTP sender.
func NewSMTPSender() *SMTPSender { return &SMTPSender{} }

// Test validates the SMTP handshake and credentials without sending an email.
func (s *SMTPSender) Test(ctx context.Context, cfg domain.KindleSMTPConfig, password string) error {
	cfg = cfg.Normalized()
	client, err := s.dialAndAuth(ctx, cfg, password)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	return client.Quit()
}

// Send transmits filePath as an EPUB attachment to cfg.KindleEmail.
func (s *SMTPSender) Send(ctx context.Context, cfg domain.KindleSMTPConfig, password, filePath, displayName string) error {
	cfg = cfg.Normalized()
	data, err := os.ReadFile(filePath)
	if err != nil {
		return fmt.Errorf("read epub: %w", err)
	}
	if displayName == "" {
		displayName = filepath.Base(filePath)
	}
	msg, err := buildMIMEMessage(cfg.FromEmail, cfg.KindleEmail, displayName, data)
	if err != nil {
		return fmt.Errorf("build mime message: %w", err)
	}

	client, err := s.dialAndAuth(ctx, cfg, password)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()

	if err := client.Mail(cfg.FromEmail); err != nil {
		return fmt.Errorf("smtp MAIL FROM: %w", err)
	}
	if err := client.Rcpt(cfg.KindleEmail); err != nil {
		return fmt.Errorf("smtp RCPT TO: %w", err)
	}
	w, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp DATA: %w", err)
	}
	if _, err := w.Write(msg); err != nil {
		_ = w.Close()
		return fmt.Errorf("smtp write body: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("smtp finish body: %w", err)
	}
	return client.Quit()
}

func (s *SMTPSender) dialAndAuth(ctx context.Context, cfg domain.KindleSMTPConfig, password string) (*smtp.Client, error) {
	if strings.TrimSpace(cfg.SMTPHost) == "" || strings.TrimSpace(cfg.FromEmail) == "" {
		return nil, domain.ErrKindleNotConfigured
	}
	addr := net.JoinHostPort(strings.TrimSpace(cfg.SMTPHost), strconv.Itoa(cfg.SMTPPort))
	dialer := &net.Dialer{Timeout: 20 * time.Second}
	if deadline, ok := ctx.Deadline(); ok {
		dialer.Deadline = deadline
	}

	var conn net.Conn
	var err error
	if cfg.Security == "tls" {
		tlsDialer := &tls.Dialer{
			NetDialer: dialer,
			Config:    &tls.Config{ServerName: strings.TrimSpace(cfg.SMTPHost)},
		}
		conn, err = tlsDialer.DialContext(ctx, "tcp", addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return nil, fmt.Errorf("smtp connect %s: %w", addr, err)
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}

	client, err := smtp.NewClient(conn, strings.TrimSpace(cfg.SMTPHost))
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("smtp handshake: %w", err)
	}

	if cfg.Security == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(&tls.Config{ServerName: strings.TrimSpace(cfg.SMTPHost)}); err != nil {
				_ = client.Close()
				return nil, fmt.Errorf("smtp STARTTLS: %w", err)
			}
		}
	}

	user := strings.TrimSpace(cfg.SMTPUser)
	if user == "" {
		user = strings.TrimSpace(cfg.FromEmail)
	}
	if password != "" && cfg.Security != "none" {
		auth := smtp.PlainAuth("", user, password, strings.TrimSpace(cfg.SMTPHost))
		if err := client.Auth(auth); err != nil {
			_ = client.Close()
			return nil, fmt.Errorf("smtp auth: %w", err)
		}
	} else if password != "" {
		if ok, _ := client.Extension("AUTH"); ok {
			auth := smtp.PlainAuth("", user, password, strings.TrimSpace(cfg.SMTPHost))
			if err := client.Auth(auth); err != nil {
				_ = client.Close()
				return nil, fmt.Errorf("smtp auth: %w", err)
			}
		}
	}

	return client, nil
}

func buildMIMEMessage(from, to, fileName string, attachment []byte) ([]byte, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)

	subject := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	headers := []string{
		fmt.Sprintf("From: %s", from),
		fmt.Sprintf("To: %s", to),
		fmt.Sprintf("Subject: %s", mime.QEncoding.Encode("utf-8", subject)),
		"MIME-Version: 1.0",
		fmt.Sprintf("Content-Type: multipart/mixed; boundary=%q", mw.Boundary()),
	}
	var out bytes.Buffer
	for _, h := range headers {
		out.WriteString(h)
		out.WriteString("\r\n")
	}
	out.WriteString("\r\n")

	// Plain text body
	textHdr := make(textproto.MIMEHeader)
	textHdr.Set("Content-Type", "text/plain; charset=utf-8")
	tw, err := mw.CreatePart(textHdr)
	if err != nil {
		return nil, err
	}
	_, _ = tw.Write([]byte("Enviado pelo Hanko Press.\r\n"))

	// Attachment part
	safeName := strings.ReplaceAll(fileName, `"`, "")
	attHdr := make(textproto.MIMEHeader)
	attHdr.Set("Content-Type", fmt.Sprintf("application/epub+zip; name=%q", safeName))
	attHdr.Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", safeName))
	attHdr.Set("Content-Transfer-Encoding", "base64")
	aw, err := mw.CreatePart(attHdr)
	if err != nil {
		return nil, err
	}

	encoded := base64.StdEncoding.EncodeToString(attachment)
	for i := 0; i < len(encoded); i += 76 {
		end := i + 76
		if end > len(encoded) {
			end = len(encoded)
		}
		_, _ = aw.Write([]byte(encoded[i:end] + "\r\n"))
	}

	if err := mw.Close(); err != nil {
		return nil, err
	}
	out.Write(buf.Bytes())
	return out.Bytes(), nil
}
