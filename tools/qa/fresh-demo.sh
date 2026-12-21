#!/bin/bash
# usage: fresh-demo.sh <run dir>   (restarts the embedded demo helper in that dir with a clean slate, writes pid and token)
set -u
D="$1"
cd "$D"
[ -f pid ] && kill "$(cat pid)" 2>/dev/null
sleep 1
rm -rf data
PORT=$(python3 -c "import json;print(json.load(open('config.json'))['port'])")
HUBPORT=$(python3 -c "import json;print(json.load(open('config.json')).get('hubPort',8766))")
echo "{\"port\":$PORT,\"pin\":\"123456\",\"hubPort\":$HUBPORT}" > config.json
(nohup ./vc -demo -config config.json > out.log 2>&1 & echo $! > pid)
for i in $(seq 1 30); do
  T=$(curl -s -m 2 -X POST -H 'Content-Type: application/json' -d '{"pin":"123456","name":"qa"}' "http://127.0.0.1:$PORT/api/pair" | python3 -c "import json,sys
try: print(json.load(sys.stdin).get('token',''))
except Exception: print('')")
  if [ -n "$T" ]; then echo "$T" > token; echo "helper up on $PORT pid $(cat pid)"; exit 0; fi
  sleep 0.3
done
echo "helper did not come up"; tail -5 out.log; exit 1
