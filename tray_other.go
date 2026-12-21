//go:build !windows

package main

import "context"

// The tray icon is a Windows feature. Elsewhere the console is the interface.
func runTray(ctx context.Context, app *App, quit func()) {}
