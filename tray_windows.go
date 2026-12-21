//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

// A small icon in the Windows notification area (system tray), so the player
// can see the helper is running and get the address and PIN without finding
// its console window. It only shows things and copies text: it never touches
// the game.

var (
	shell32  = syscall.NewLazyDLL("shell32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procShellNotifyIcon   = shell32.NewProc("Shell_NotifyIconW")
	procShellExecute      = shell32.NewProc("ShellExecuteW")
	procGetModuleHandle   = kernel32.NewProc("GetModuleHandleW")
	procGlobalAlloc       = kernel32.NewProc("GlobalAlloc")
	procGlobalLock        = kernel32.NewProc("GlobalLock")
	procGlobalUnlock      = kernel32.NewProc("GlobalUnlock")
	procGlobalFree        = kernel32.NewProc("GlobalFree")
	procMoveMemory        = kernel32.NewProc("RtlMoveMemory")
	procRegisterClassEx   = user32.NewProc("RegisterClassExW")
	procCreateWindowEx    = user32.NewProc("CreateWindowExW")
	procDefWindowProc     = user32.NewProc("DefWindowProcW")
	procDestroyWindow     = user32.NewProc("DestroyWindow")
	procGetMessage        = user32.NewProc("GetMessageW")
	procDispatchMessage   = user32.NewProc("DispatchMessageW")
	procPostMessage       = user32.NewProc("PostMessageW")
	procPostQuitMessage   = user32.NewProc("PostQuitMessage")
	procRegisterWindowMsg = user32.NewProc("RegisterWindowMessageW")
	procCreatePopupMenu   = user32.NewProc("CreatePopupMenu")
	procAppendMenu        = user32.NewProc("AppendMenuW")
	procTrackPopupMenu    = user32.NewProc("TrackPopupMenu")
	procDestroyMenu       = user32.NewProc("DestroyMenu")
	procSetForeground     = user32.NewProc("SetForegroundWindow")
	procGetCursorPos      = user32.NewProc("GetCursorPos")
	procLoadIcon          = user32.NewProc("LoadIconW")
	procCreateIconFromRes = user32.NewProc("CreateIconFromResourceEx")
	procOpenClipboard     = user32.NewProc("OpenClipboard")
	procEmptyClipboard    = user32.NewProc("EmptyClipboard")
	procSetClipboardData  = user32.NewProc("SetClipboardData")
	procCloseClipboard    = user32.NewProc("CloseClipboard")
)

const (
	wmNull      = 0x0000
	wmDestroy   = 0x0002
	wmClose     = 0x0010
	wmLButtonUp = 0x0202
	wmRButtonUp = 0x0205
	wmTray      = 0x8000 + 1 // WM_APP + 1: the icon was clicked

	nimAdd     = 0
	nimDelete  = 2
	nifMessage = 1
	nifIcon    = 2
	nifTip     = 4

	mfString    = 0x0000
	mfGrayed    = 0x0001
	mfSeparator = 0x0800

	tpmRightButton = 0x0002
	tpmNoNotify    = 0x0080
	tpmReturnCmd   = 0x0100

	cfUnicodeText = 13
	gmemMoveable  = 0x0002
	idiApp        = 32512
	swShowNormal  = 1

	trayCopyAddr = 1
	trayCopyPIN  = 2
	trayOpen     = 3
	trayQuit     = 4
)

// notifyIconData mirrors NOTIFYICONDATAW.
type notifyIconData struct {
	cbSize           uint32
	hWnd             uintptr
	uID              uint32
	uFlags           uint32
	uCallbackMessage uint32
	hIcon            uintptr
	szTip            [128]uint16
	dwState          uint32
	dwStateMask      uint32
	szInfo           [256]uint16
	uVersion         uint32
	szInfoTitle      [64]uint16
	dwInfoFlags      uint32
	guidItem         [16]byte
	hBalloonIcon     uintptr
}

// wndClassEx mirrors WNDCLASSEXW.
type wndClassEx struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

// winMsg mirrors MSG, with room to spare.
type winMsg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      [2]int32
	_       [8]byte
}

type trayIcon struct {
	app            *App
	quit           func()
	hwnd           uintptr
	icon           uintptr
	taskbarCreated uint32
}

// One helper has one tray icon; the window procedure finds it here.
var tray *trayIcon

// runTray shows the tray icon until ctx ends. quit is called when the player
// picks Quit from the icon's menu. If the icon cannot be made the helper
// carries on without it.
func runTray(ctx context.Context, app *App, quit func()) {
	runtime.LockOSThread() // a window's messages come to the thread that made it
	defer runtime.UnlockOSThread()

	t := &trayIcon{app: app, quit: quit}
	tray = t
	inst, _, _ := procGetModuleHandle.Call(0)
	class, _ := syscall.UTF16PtrFromString("VerseCompanionTray")
	wc := wndClassEx{lpfnWndProc: syscall.NewCallback(trayWndProc), hInstance: inst, lpszClassName: class}
	wc.cbSize = uint32(unsafe.Sizeof(wc))
	if atom, _, err := procRegisterClassEx.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		trayFailed("window class", err)
		return
	}
	title, _ := syscall.UTF16PtrFromString("Verse Companion")
	var err error
	t.hwnd, _, err = procCreateWindowEx.Call(0, uintptr(unsafe.Pointer(class)), uintptr(unsafe.Pointer(title)), 0, 0, 0, 0, 0, 0, 0, inst, 0)
	if t.hwnd == 0 {
		trayFailed("window", err)
		return
	}
	t.icon = trayLoadIcon()
	// Explorer sends this when the taskbar is made again (after it restarts).
	name, _ := syscall.UTF16PtrFromString("TaskbarCreated")
	r, _, _ := procRegisterWindowMsg.Call(uintptr(unsafe.Pointer(name)))
	t.taskbarCreated = uint32(r)
	t.add()

	go func() {
		<-ctx.Done()
		procPostMessage.Call(t.hwnd, wmClose, 0, 0)
	}()
	var m winMsg
	for {
		r, _, _ := procGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		procDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

// trayFailed says why there is no tray icon. The helper works without it.
func trayFailed(what string, err error) {
	fmt.Fprintf(os.Stderr, "  (No tray icon: the %s could not be made: %v)\n", what, err)
}

// trayLoadIcon makes the icon from the app's own picture, or falls back to
// the standard Windows program icon.
func trayLoadIcon() uintptr {
	if png, err := webFS.ReadFile("web/icon-180.png"); err == nil && len(png) > 0 {
		h, _, _ := procCreateIconFromRes.Call(uintptr(unsafe.Pointer(&png[0])), uintptr(len(png)), 1, 0x00030000, 32, 32, 0)
		if h != 0 {
			return h
		}
	}
	h, _, _ := procLoadIcon.Call(0, idiApp)
	return h
}

func (t *trayIcon) data() *notifyIconData {
	d := &notifyIconData{hWnd: t.hwnd, uID: 1}
	d.cbSize = uint32(unsafe.Sizeof(*d))
	return d
}

func (t *trayIcon) add() {
	d := t.data()
	d.uFlags = nifMessage | nifIcon | nifTip
	d.uCallbackMessage = wmTray
	d.hIcon = t.icon
	tip := "Verse Companion is running. Click for the address and PIN."
	if t.app.demo {
		tip = "Verse Companion is running (demo). Click for the address and PIN."
	}
	copy(d.szTip[:len(d.szTip)-1], syscall.StringToUTF16(tip))
	if ok, _, err := procShellNotifyIcon.Call(nimAdd, uintptr(unsafe.Pointer(d))); ok == 0 {
		trayFailed("icon", err)
	}
}

func (t *trayIcon) remove() {
	procShellNotifyIcon.Call(nimDelete, uintptr(unsafe.Pointer(t.data())))
}

func trayWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	t := tray
	switch {
	case t == nil:
	case msg == wmTray:
		if l := uint32(lParam) & 0xffff; l == wmLButtonUp || l == wmRButtonUp {
			t.menu()
		}
		return 0
	case msg == wmClose:
		procDestroyWindow.Call(hwnd)
		return 0
	case msg == wmDestroy:
		t.remove()
		procPostQuitMessage.Call(0)
		return 0
	case t.taskbarCreated != 0 && msg == t.taskbarCreated:
		t.add()
		return 0
	}
	r, _, _ := procDefWindowProc.Call(hwnd, uintptr(msg), wParam, lParam)
	return r
}

// trayInfo is what the menu shows.
type trayInfo struct {
	addr, pin, game string
	paired          int
}

func (a *App) trayInfo() trayInfo {
	var i trayInfo
	port := 0
	a.cfg.view(func(c *Config) { port, i.pin, i.paired = c.Port, c.PIN, len(c.Tokens) })
	host := "localhost"
	if addrs := lanAddresses(); len(addrs) > 0 {
		host = addrs[0]
	}
	i.addr = fmt.Sprintf("http://%s:%d", host, port)
	i.game = trayGameLine(a.live.linkCopy())
	return i
}

func trayGameLine(l LinkStatus) string {
	switch {
	case l.Demo:
		return "Demo data (not your game)"
	case l.State == "live":
		return "Game: connected"
	case l.State == "stalled":
		return "Game: connected, not sending right now"
	case l.State == "bad-passphrase" || l.State == "no-passphrase":
		return "Game: passphrase needed (see the tablet)"
	}
	return "Game: not connected"
}

func (t *trayIcon) menu() {
	info := t.app.trayInfo()
	m, _, _ := procCreatePopupMenu.Call()
	if m == 0 {
		return
	}
	defer procDestroyMenu.Call(m)
	item := func(flags, id uintptr, text string) {
		p, _ := syscall.UTF16PtrFromString(text)
		procAppendMenu.Call(m, flags, id, uintptr(unsafe.Pointer(p)))
	}
	devices := fmt.Sprintf("%d devices paired", info.paired)
	if info.paired == 1 {
		devices = "1 device paired"
	}
	item(mfString|mfGrayed, 0, "Verse Companion "+version+" is running")
	item(mfString|mfGrayed, 0, info.game)
	item(mfString|mfGrayed, 0, devices)
	item(mfSeparator, 0, "")
	item(mfString, trayCopyAddr, "Copy address:  "+info.addr)
	item(mfString, trayCopyPIN, "Copy PIN:  "+info.pin)
	item(mfString, trayOpen, "Open the app on this PC")
	item(mfSeparator, 0, "")
	item(mfString, trayQuit, "Quit Verse Companion")

	var pt [2]int32
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt[0])))
	// Without these two calls the menu does not close when the player clicks
	// somewhere else.
	procSetForeground.Call(t.hwnd)
	cmd, _, _ := procTrackPopupMenu.Call(m, tpmRightButton|tpmNoNotify|tpmReturnCmd, uintptr(pt[0]), uintptr(pt[1]), 0, t.hwnd, 0)
	procPostMessage.Call(t.hwnd, wmNull, 0, 0)

	switch cmd {
	case trayCopyAddr:
		t.copyText(info.addr)
	case trayCopyPIN:
		t.copyText(info.pin)
	case trayOpen:
		port := 0
		t.app.cfg.view(func(c *Config) { port = c.Port })
		verb, _ := syscall.UTF16PtrFromString("open")
		url, _ := syscall.UTF16PtrFromString(fmt.Sprintf("http://localhost:%d", port))
		procShellExecute.Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(url)), 0, 0, swShowNormal)
	case trayQuit:
		t.quit()
	}
}

// copyText puts text on the Windows clipboard.
func (t *trayIcon) copyText(s string) {
	u := syscall.StringToUTF16(s) // ends with a zero
	size := uintptr(len(u)) * 2
	if ok, _, _ := procOpenClipboard.Call(t.hwnd); ok == 0 {
		return
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	h, _, _ := procGlobalAlloc.Call(gmemMoveable, size)
	if h == 0 {
		return
	}
	p, _, _ := procGlobalLock.Call(h)
	if p == 0 {
		procGlobalFree.Call(h)
		return
	}
	procMoveMemory.Call(p, uintptr(unsafe.Pointer(&u[0])), size)
	procGlobalUnlock.Call(h)
	// On success the clipboard owns the memory.
	if r, _, _ := procSetClipboardData.Call(cfUnicodeText, h); r == 0 {
		procGlobalFree.Call(h)
	}
}
