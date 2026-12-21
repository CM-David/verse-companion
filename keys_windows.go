//go:build windows

package main

import (
	"errors"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32            = syscall.NewLazyDLL("user32.dll")
	procSendInput     = user32.NewProc("SendInput")
	procGetForeground = user32.NewProc("GetForegroundWindow")
	procGetWindowText = user32.NewProc("GetWindowTextW")
	keyMu             sync.Mutex
)

const canSendKeys = true

const (
	inputKeyboard    = 1
	keyEventExtended = 0x0001
	keyEventKeyUp    = 0x0002
	keyEventScancode = 0x0008
)

type keybdInput struct {
	wVk         uint16
	wScan       uint16
	dwFlags     uint32
	time        uint32
	dwExtraInfo uintptr
}

// input mirrors the Win32 INPUT structure (40 bytes on 64-bit Windows).
type input struct {
	typ uint32
	ki  keybdInput
	_   [8]byte
}

func sendScan(sc scan, up bool) error {
	flags := uint32(keyEventScancode)
	if sc.extended {
		flags |= keyEventExtended
	}
	if up {
		flags |= keyEventKeyUp
	}
	in := input{typ: inputKeyboard, ki: keybdInput{wScan: sc.code, dwFlags: flags}}
	n, _, err := procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	if n != 1 {
		return err
	}
	return nil
}

func gameFocused() bool {
	hwnd, _, _ := procGetForeground.Call()
	if hwnd == 0 {
		return false
	}
	buf := make([]uint16, 256)
	procGetWindowText.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return strings.Contains(syscall.UTF16ToString(buf), "Star Citizen")
}

// pressKeys presses one key combination in the game window, once.
func pressKeys(keys []string, holdMs int, requireFocus bool) error {
	keyMu.Lock()
	defer keyMu.Unlock()
	if requireFocus && !gameFocused() {
		return errors.New("Star Citizen is not the active window on the PC")
	}
	codes, err := resolveKeys(keys)
	if err != nil {
		return err
	}
	holdFor := time.Duration(holdMs) * time.Millisecond
	if holdFor <= 0 {
		holdFor = 60 * time.Millisecond
	}
	if holdFor > 5*time.Second {
		holdFor = 5 * time.Second
	}
	for i, sc := range codes {
		if err := sendScan(sc, false); err != nil {
			for j := i - 1; j >= 0; j-- {
				sendScan(codes[j], true)
			}
			return err
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(holdFor)
	for i := len(codes) - 1; i >= 0; i-- {
		sendScan(codes[i], true)
	}
	return nil
}
