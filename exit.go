package main

import (
	"bufio"
	"fmt"
	"os"
	"runtime"
)

// fatal reports a problem that stops the helper from starting, then exits.
// On Windows the helper is normally started with a double-click, and its
// window would close before the message could be read, so it waits for Enter.
func fatal(format string, args ...any) {
	fmt.Fprintln(os.Stderr)
	fmt.Fprintf(os.Stderr, "  "+format+"\n", args...)
	if runtime.GOOS == "windows" {
		fmt.Fprintln(os.Stderr)
		fmt.Fprint(os.Stderr, "  Press Enter to close this window.")
		bufio.NewReader(os.Stdin).ReadString('\n')
	}
	os.Exit(1)
}
