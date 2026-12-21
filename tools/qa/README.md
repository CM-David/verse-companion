# QA scripts

Scripts used to check the app while it was built. They need Node.js with
Playwright and a Chromium it can launch. None of them is needed to use or
build Verse Companion.

| Script | What it does |
|---|---|
| `check-modules.sh <web/js>` | Syntax-checks every JavaScript module (plain `node --check` does not catch errors in ES modules). |
| `safari-scan.js <web>` | Lists uses of browser features that older Safari versions lack. |
| `fresh-demo.sh <dir>` | Restarts a demo helper (`<dir>/vc`, built with `go build -o <dir>/vc .`) with a clean slate and writes `<dir>/token`. `<dir>/config.json` must hold at least `{"port":8795}`. |
| `final-qa.js <base url> <token file> <shot dir>` | Opens every screen and sub-tab at three iPad sizes; reports script errors, anything running off the screen, small touch targets and text boxes that would make Safari zoom. |
| `social-e2e.js <base url> <token file> <shot dir>` | Walks through Social against the demo hub. Needs a freshly started demo helper. |
| `org-e2e.js <base url> <token file> <shot dir>` | The same for Org. Needs a freshly started demo helper. |
| `two-helpers.js <helper binary> <work dir> <shot dir>` | Starts two helpers (ports 8791 to 8794), lets one host its hub and the other join, and walks through friends, party, beacon and org between them. |

Typical run:

    go build -o /tmp/vc/vc .
    echo '{"port":8795}' > /tmp/vc/config.json
    tools/qa/fresh-demo.sh /tmp/vc && node tools/qa/social-e2e.js http://127.0.0.1:8795 /tmp/vc/token /tmp/shots
    tools/qa/fresh-demo.sh /tmp/vc && node tools/qa/org-e2e.js http://127.0.0.1:8795 /tmp/vc/token /tmp/shots
    tools/qa/fresh-demo.sh /tmp/vc && node tools/qa/final-qa.js http://127.0.0.1:8795 /tmp/vc/token /tmp/shots
    node tools/qa/two-helpers.js /tmp/vc/vc /tmp/two /tmp/shots
