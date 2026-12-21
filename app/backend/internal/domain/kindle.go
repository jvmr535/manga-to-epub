package domain

import "context"

// KindleSMTPConfig holds persisted settings for remote email delivery.
type KindleSMTPConfig struct {
	KindleEmail string `json:"kindleEmail"` // recipient: name@kindle.com
	FromEmail   string `json:"fromEmail"`   // approved Amazon sender
	SMTPHost    string `json:"smtpHost"`    // e.g. smtp.gmail.com
	SMTPPort    int    `json:"smtpPort"`    // e.g. 587 (STARTTLS) or 465 (TLS)
	SMTPUser    string `json:"smtpUser"`
	Security    string `json:"security"`  // "starttls" | "tls" | "none"
	MaxFileMB   int    `json:"maxFileMB"` // raw EPUB limit before Base64 (default 18)
}

// DefaultKindleSMTPConfig returns safe defaults for Gmail/Outlook STARTTLS.
func DefaultKindleSMTPConfig() KindleSMTPConfig {
	return KindleSMTPConfig{
		SMTPPort:  587,
		Security:  "starttls",
		MaxFileMB: 18,
	}
}

// Valid checks whether security and numeric bounds are valid.
func (c KindleSMTPConfig) Valid() bool {
	switch c.Security {
	case "", "starttls", "tls", "none":
	default:
		return false
	}
	if c.SMTPPort < 0 || c.SMTPPort > 65535 {
		return false
	}
	if c.MaxFileMB < 0 || c.MaxFileMB > 200 {
		return false
	}
	return true
}

// Normalized fills defaults for empty optional fields.
func (c KindleSMTPConfig) Normalized() KindleSMTPConfig {
	if c.Security == "" {
		c.Security = "starttls"
	}
	if c.SMTPPort == 0 {
		if c.Security == "tls" {
			c.SMTPPort = 465
		} else {
			c.SMTPPort = 587
		}
	}
	if c.MaxFileMB <= 0 {
		c.MaxFileMB = 18
	}
	return c
}

// KindleSMTPStatus is returned to the UI without exposing the password.
type KindleSMTPStatus struct {
	KindleSMTPConfig
	PasswordConfigured bool `json:"passwordConfigured"`
}

// KindleSendRequest represents a remote delivery request.
type KindleSendRequest struct {
	FilePaths []string `json:"filePaths"`
	Optimize  bool     `json:"optimize"`
}

// KindleSendItemResult reports per-file remote delivery outcome.
type KindleSendItemResult struct {
	FilePath  string `json:"filePath"`
	FileName  string `json:"fileName"`
	SizeBytes int64  `json:"sizeBytes"`
	SentBytes int64  `json:"sentBytes,omitempty"`
	Optimized bool   `json:"optimized,omitempty"`
	Status    string `json:"status"` // "sent" | "failed" | "skipped_too_large"
	Error     string `json:"error,omitempty"`
}

// KindleFileItem describes a local EPUB file eligible to send to Kindle.
type KindleFileItem struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Kind      string `json:"kind"` // "volume" | "issue"
	SizeBytes int64  `json:"sizeBytes"`
}

// KindleEmailSender sends an attachment over SMTP.
type KindleEmailSender interface {
	Send(ctx context.Context, cfg KindleSMTPConfig, password, filePath, displayName string) error
	Test(ctx context.Context, cfg KindleSMTPConfig, password string) error
}

// KindleDevice describes a detected USB-connected Kindle.
type KindleDevice struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	MountPath  string `json:"mountPath"`
	DocsPath   string `json:"docsPath"`
	FreeBytes  uint64 `json:"freeBytes"`
	TotalBytes uint64 `json:"totalBytes"`
	Transport  string `json:"transport"` // "usb_mass_storage" | "manual"
}

// KindleConverterInfo reports availability of optional local converters.
type KindleConverterInfo struct {
	ID        string `json:"id"`   // "calibre" | "kcc"
	Name      string `json:"name"` // display name
	Path      string `json:"path"`
	Available bool   `json:"available"`
}

// KindleUSBConfig holds persisted USB transfer preferences.
type KindleUSBConfig struct {
	Mode         string `json:"mode"`         // "convert" | "raw_epub"
	Converter    string `json:"converter"`    // "calibre" | "kcc"
	OutputFormat string `json:"outputFormat"` // "azw3" | "mobi" | "epub"
	FolderLayout string `json:"folderLayout"` // "author_work" | "flat"
	Overwrite    bool   `json:"overwrite"`
	CustomMount  string `json:"customMount"`
}

// DefaultKindleUSBConfig returns default USB transfer settings.
func DefaultKindleUSBConfig() KindleUSBConfig {
	return KindleUSBConfig{
		Mode:         "convert",
		Converter:    "calibre",
		OutputFormat: "azw3",
		FolderLayout: "author_work",
		Overwrite:    false,
	}
}

// Valid validates USB config values.
func (c KindleUSBConfig) Valid() bool {
	switch c.Mode {
	case "", "convert", "raw_epub":
	default:
		return false
	}
	switch c.Converter {
	case "", "calibre", "kcc":
	default:
		return false
	}
	switch c.OutputFormat {
	case "", "azw3", "mobi", "epub":
	default:
		return false
	}
	switch c.FolderLayout {
	case "", "author_work", "flat":
	default:
		return false
	}
	return true
}

// Normalized fills defaults for empty USB config fields.
func (c KindleUSBConfig) Normalized() KindleUSBConfig {
	if c.Mode == "" {
		c.Mode = "convert"
	}
	if c.Converter == "" {
		c.Converter = "calibre"
	}
	if c.OutputFormat == "" {
		if c.Mode == "raw_epub" {
			c.OutputFormat = "epub"
		} else {
			c.OutputFormat = "azw3"
		}
	}
	if c.FolderLayout == "" {
		c.FolderLayout = "author_work"
	}
	return c
}

// KindleUSBTransferRequest requests transferring files to a mounted Kindle.
type KindleUSBTransferRequest struct {
	MountPath string   `json:"mountPath"`
	FilePaths []string `json:"filePaths"`
	Mode      string   `json:"mode,omitempty"`
	Overwrite *bool    `json:"overwrite,omitempty"`
}

// KindleUSBItemResult reports per-file USB transfer outcome.
type KindleUSBItemResult struct {
	SourcePath string `json:"sourcePath"`
	DestPath   string `json:"destPath,omitempty"`
	FileName   string `json:"fileName"`
	SizeBytes  int64  `json:"sizeBytes"`
	Format     string `json:"format"` // "azw3" | "mobi" | "epub"
	Status     string `json:"status"` // "copied" | "converted_and_copied" | "skipped_exists" | "failed"
	Error      string `json:"error,omitempty"`
}

// KindleDeviceDetector finds mounted Kindle devices on the host OS.
type KindleDeviceDetector interface {
	Detect(ctx context.Context) ([]KindleDevice, error)
}

// KindleConverter converts an .epub into a USB-readable Kindle format.
type KindleConverter interface {
	List(ctx context.Context) []KindleConverterInfo
	Convert(ctx context.Context, converterID, inputEPUB, outputFormat, outDir string) (string, error)
}
