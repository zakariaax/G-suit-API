#!/bin/bash
# Double-click this file on a Mac to start the app.
cd "$(dirname "$0")"
export PATH="$PATH:/usr/sbin:/usr/local/bin:/opt/homebrew/bin"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it from https://nodejs.org (LTS version), then double-click this file again."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi
[ -f config.json ] || cp config.example.json config.json
[ -d node_modules ] || npm install
PORT=$(node -e 'try{console.log(require("./config.json").port||3000)}catch(e){console.log(3000)}')

# Try to stop an older copy of the app on the same port. If that fails,
# the app simply starts on the next free port and opens that one.
OLD=$(lsof -ti tcp:$PORT -sTCP:LISTEN 2>/dev/null)
if [ -n "$OLD" ]; then
  echo "Stopping the old copy of the app (process $OLD)..."
  kill $OLD 2>/dev/null; sleep 1
  OLD=$(lsof -ti tcp:$PORT -sTCP:LISTEN 2>/dev/null)
  [ -n "$OLD" ] && kill -9 $OLD 2>/dev/null && sleep 1
fi

OPEN_BROWSER=1 node server.js
