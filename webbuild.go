package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"sync"
)

// webStamp is a short fingerprint of the tablet app's files. A tablet keeps
// the stamp it loaded with; when it reconnects to a helper whose stamp is
// different, the helper was updated and the tablet reloads to get the new app.
func webStamp(fsys fs.FS) string {
	sum := sha256.New()
	_ = fs.WalkDir(fsys, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		data, err := fs.ReadFile(fsys, path)
		if err != nil {
			return nil
		}
		sum.Write([]byte(path))
		sum.Write([]byte{0})
		sum.Write(data)
		sum.Write([]byte{0})
		return nil
	})
	return hex.EncodeToString(sum.Sum(nil))[:16]
}

var builtInStamp = sync.OnceValue(func() string {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		return ""
	}
	return webStamp(sub)
})

// webBuild is the stamp of the app this helper is serving. Files served from
// a folder (-web) can change while it runs, so those are read each time.
func (a *App) webBuild() string {
	if a.webDir != "" {
		return webStamp(os.DirFS(a.webDir))
	}
	return builtInStamp()
}
