//go:build !windows

package main

import "errors"

const canSendKeys = false

func gameFocused() bool { return false }

func pressKeys(keys []string, holdMs int, requireFocus bool) error {
	if _, err := resolveKeys(keys); err != nil {
		return err
	}
	return errors.New("key presses can only be sent on Windows")
}
