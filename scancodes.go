package main

import (
	"fmt"
	"strings"
)

// scan is a keyboard scan code (set 1). Games read these rather than
// virtual key codes.
type scan struct {
	code     uint16
	extended bool
}

var scanCodes = map[string]scan{
	"ESC": {0x01, false}, "1": {0x02, false}, "2": {0x03, false}, "3": {0x04, false},
	"4": {0x05, false}, "5": {0x06, false}, "6": {0x07, false}, "7": {0x08, false},
	"8": {0x09, false}, "9": {0x0A, false}, "0": {0x0B, false}, "MINUS": {0x0C, false},
	"EQUALS": {0x0D, false}, "BACKSPACE": {0x0E, false}, "TAB": {0x0F, false},
	"Q": {0x10, false}, "W": {0x11, false}, "E": {0x12, false}, "R": {0x13, false},
	"T": {0x14, false}, "Y": {0x15, false}, "U": {0x16, false}, "I": {0x17, false},
	"O": {0x18, false}, "P": {0x19, false}, "LBRACKET": {0x1A, false}, "RBRACKET": {0x1B, false},
	"ENTER": {0x1C, false}, "LCTRL": {0x1D, false},
	"A": {0x1E, false}, "S": {0x1F, false}, "D": {0x20, false}, "F": {0x21, false},
	"G": {0x22, false}, "H": {0x23, false}, "J": {0x24, false}, "K": {0x25, false},
	"L": {0x26, false}, "SEMICOLON": {0x27, false}, "APOSTROPHE": {0x28, false},
	"GRAVE": {0x29, false}, "LSHIFT": {0x2A, false}, "BACKSLASH": {0x2B, false},
	"Z": {0x2C, false}, "X": {0x2D, false}, "C": {0x2E, false}, "V": {0x2F, false},
	"B": {0x30, false}, "N": {0x31, false}, "M": {0x32, false}, "COMMA": {0x33, false},
	"PERIOD": {0x34, false}, "SLASH": {0x35, false}, "RSHIFT": {0x36, false},
	"LALT": {0x38, false}, "SPACE": {0x39, false}, "CAPSLOCK": {0x3A, false},
	"F1": {0x3B, false}, "F2": {0x3C, false}, "F3": {0x3D, false}, "F4": {0x3E, false},
	"F5": {0x3F, false}, "F6": {0x40, false}, "F7": {0x41, false}, "F8": {0x42, false},
	"F9": {0x43, false}, "F10": {0x44, false}, "F11": {0x57, false}, "F12": {0x58, false},
	"RCTRL": {0x1D, true}, "RALT": {0x38, true},
	"HOME": {0x47, true}, "UP": {0x48, true}, "PAGEUP": {0x49, true},
	"LEFT": {0x4B, true}, "RIGHT": {0x4D, true}, "END": {0x4F, true},
	"DOWN": {0x50, true}, "PAGEDOWN": {0x51, true}, "INSERT": {0x52, true}, "DELETE": {0x53, true},
	"NUM0": {0x52, false}, "NUM1": {0x4F, false}, "NUM2": {0x50, false}, "NUM3": {0x51, false},
	"NUM4": {0x4B, false}, "NUM5": {0x4C, false}, "NUM6": {0x4D, false}, "NUM7": {0x47, false},
	"NUM8": {0x48, false}, "NUM9": {0x49, false}, "NUMENTER": {0x1C, true},
}

type charScan struct {
	scan  scan
	shift bool
}

// charScans maps characters typed into chat (for emotes) on a US layout.
var charScans = func() map[rune]charScan {
	m := map[rune]charScan{
		' ': {scanCodes["SPACE"], false}, '/': {scanCodes["SLASH"], false},
		'-': {scanCodes["MINUS"], false}, '_': {scanCodes["MINUS"], true},
	}
	for r := 'a'; r <= 'z'; r++ {
		sc := scanCodes[strings.ToUpper(string(r))]
		m[r] = charScan{sc, false}
		m[r-'a'+'A'] = charScan{sc, true}
	}
	for r := '0'; r <= '9'; r++ {
		m[r] = charScan{scanCodes[string(r)], false}
	}
	return m
}()

func resolveKeys(names []string) ([]scan, error) {
	if len(names) == 0 {
		return nil, fmt.Errorf("this button has no keys set")
	}
	out := make([]scan, 0, len(names))
	for _, n := range names {
		sc, ok := scanCodes[strings.ToUpper(strings.TrimSpace(n))]
		if !ok {
			return nil, fmt.Errorf("unknown key name %q in config.json", n)
		}
		out = append(out, sc)
	}
	return out, nil
}
