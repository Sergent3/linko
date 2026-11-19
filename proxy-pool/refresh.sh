#!/bin/bash
# Refresh harian pool proxy Linko:
#   1. Scrape https://spys.one/en/https-ssl-proxy/ via service browser (Cloudflare)
#   2. Ekstrak kandidat "ip:port" dari DOM ter-render
#   3. Validasi tiap kandidat (CONNECT -> generate_204) dari dalam linko-net
#   4. Tulis atomik ke pool.txt; jika 0 yang lolos, pool lama dipertahankan
# Pemakaian: refresh.sh  (dipanggil cron, aman dijalankan berulang)
set -u
BASE=/home/gbak/linko/proxy-pool
POOL="$BASE/pool.txt"
TMP="$BASE/pool.tmp"
DATA=/tmp/spys-data
mkdir -p "$DATA"

echo "[refresh $(date '+%F %T')] mulai"

# 1) Scrape DOM ter-render via service browser Linko (Cloudflare + port hasil JS)
docker run --rm --network linko_linko-net \
  -v "$BASE/scrape.js:/tool/scrape.js:ro" \
  -v "$DATA:/data" \
  -v /home/gbak/linko/worker/node_modules:/wm:ro \
  -w /tool -e BROWSER_WS_URL=ws://browser:3000/ -e NODE_PATH=/wm \
  mcr.microsoft.com/playwright:v1.48.0-noble node /tool/scrape.js
if [ ! -s "$DATA/spys-rendered.html" ]; then
  echo "[refresh] scrape gagal: pool lama dipertahankan"; exit 1
fi

# 2) Ekstrak kandidat ip:port dari DOM ter-render (dedup, cap 120)
grep -oE '[0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]{2,5}' "$DATA/spys-rendered.html" \
  | sort -u | head -120 > "$DATA/candidates.txt"
echo "[refresh] kandidat: $(wc -l < "$DATA/candidates.txt")"

# 3) Validasi CONNECT -> generate_204 (harapkan 204), batch paralel
: > "$DATA/valid.txt"
while read -r p; do
  [ -z "$p" ] && continue
  (
    code=$(timeout 15 curl -s -o /dev/null -x "http://$p" https://www.gstatic.com/generate_204 -w '%{http_code}' 2>/dev/null)
    [ "$code" = "204" ] && echo "$p" >> "$DATA/valid.txt"
  ) &
  while [ "$(jobs -r | wc -l)" -ge 20 ]; do wait -n; done
done < "$DATA/candidates.txt"
wait

N=$(wc -l < "$DATA/valid.txt")
echo "[refresh] valid: $N"

# 4) Tulis atomik; jika 0 yang lolos, pool lama dipertahankan
if [ "$N" -gt 0 ]; then
  sort "$DATA/valid.txt" > "$TMP"
  mv "$TMP" "$POOL"
  echo "[refresh] pool diperbarui: $N proxy"
else
  echo "[refresh] 0 valid: pool lama dipertahankan"; exit 1
fi
