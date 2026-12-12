#!/bin/bash
# One replay run of github.com/JPeer264/temp-symbolicator-nuxt-wrangler at 717d274. usage: run.sh <repo dir> <run name>
set -u
HERE=$(cd "$(dirname "$0")" && pwd); DIR=$1; NAME=$2; OUT=$HERE/runs/$NAME; rm -rf $OUT; mkdir -p $OUT; cd $DIR
export NUXT_TELEMETRY_DISABLED=1 WRANGLER_SEND_METRICS=false CI=1 SENTRY_DISABLE_UPDATE_CHECK=1
export SENTRY_DSN=http://publickey@127.0.0.1:9999/1
rm -rf .output dist
node_modules/.bin/nuxt build > $OUT/build.log 2>&1 || { echo build failed; tail -20 $OUT/build.log; exit 1; }
node_modules/.bin/wrangler deploy --outdir dist --dry-run > $OUT/wrangler.log 2>&1 || { echo wrangler failed; tail -20 $OUT/wrangler.log; exit 1; }
cp dist/index.js $OUT/index.before_inject.js
node_modules/.pnpm/@sentry+cli-linux-x64@2.58.5/node_modules/@sentry/cli-linux-x64/bin/sentry-cli sourcemaps inject dist > $OUT/inject.log 2>&1
mkdir -p $OUT/tree/dist $OUT/tree/.output/server $OUT/tree/node_modules/.cache/nuxt/.nuxt/dist/server; cp -r dist/. $OUT/tree/dist/; cp -r .output/server/. $OUT/tree/.output/server/; cp -r node_modules/.cache/nuxt/.nuxt/dist/server/. $OUT/tree/node_modules/.cache/nuxt/.nuxt/dist/server/
(python3 -I $HERE/capture.py $OUT/envelopes > /dev/null 2>&1 &)
(nohup node_modules/.bin/wrangler dev dist/index.js --no-bundle --port 8787 --ip 127.0.0.1 > $OUT/dev.log 2>&1 &)
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:8787/api/__none && break; sleep 1; done
curl -s -o /dev/null -w 'worker error HTTP %{http_code}\n' http://127.0.0.1:8787/api/error
sleep 4
curl -s -o /dev/null -w 'ssr error HTTP %{http_code}\n' 'http://127.0.0.1:8787/?ssr=1'
sleep 6
pkill -f "wrangler dev"; pkill -f workerd; pkill -f capture.py
python3 -I $HERE/parse.py $OUT/envelopes
