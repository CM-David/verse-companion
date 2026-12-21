//go:build !windows

package main

import "errors"

const autoReadSupported = false

func readImageFile(path string) (ocrPage, error) {
	return ocrPage{}, errors.New("auto-read needs Windows")
}

func saveInk(m *inkMap, path string) error { return errors.New("auto-read needs Windows") }

func newScreenReader() (screenReader, error) {
	return nil, errors.New("auto-read needs Windows")
}
