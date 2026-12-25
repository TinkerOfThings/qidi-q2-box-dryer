#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Integrate QIDI Box Control into Fluidd (runs ON the printer, as root via sudo).
#   1. Material Box patch (slots / filament edits / box card / print dialog fix)
#   2. native Fluidd page + sidebar entry "QIDI Box" (/qidi-box) with dryer control
# Non-destructive: keeps .bak copies; ./restore_fluidd_integration.sh undoes it.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
FLUIDD="${FLUIDD_DIR:-/home/qidi/fluidd}"
[ -f "$FLUIDD/index.html" ] || FLUIDD=/home/mks/fluidd
[ -f "$FLUIDD/index.html" ] || { echo "Fluidd not found" >&2; exit 1; }
export FLUIDD
export FLUIDD_DIR="$FLUIDD"

echo "== 1/4 reset to factory (so re-applying is deterministic)"
python3 "$SRC/patch_fluidd_box.py" --restore >/dev/null 2>&1 || true

rollback() {
  echo "[ERROR] apply failed; restoring factory files" >&2
  local out
  if out="$(bash "$SRC/restore_fluidd_integration.sh" 2>&1)"; then
    echo "[OK] factory files restored" >&2
  else
    printf '%s\n' "$out" >&2
    echo "[ERROR] rollback FAILED: Fluidd may be broken, see the messages above" >&2
  fi
}
trap rollback ERR

echo "== 1b/4 in-memory check: both patches fit the factory bundle"
python3 "$SRC/patch_qidi_box_control.py" --check

echo "== 2/4 Material Box patch (vendor script)"
python3 "$SRC/patch_fluidd_box.py"

echo "== 3/4 Control Box card: live slot data + dryer controls (one card)"
python3 "$SRC/patch_qidi_box_control.py"

echo "== 4/4 clean up old widget / page remnants (if any)"
python3 - "$FLUIDD" "$SRC" <<'PY'
import sys
sys.path.insert(0, sys.argv[2])
import patch_fluidd_box as base
base.remove_widget(sys.argv[1])
PY

echo "== 5/5 browser auto-update helpers (service worker cache)"
python3 - "$FLUIDD" "$SRC" <<'PY'
import hashlib, os, re, sys, tempfile
fdir = sys.argv[1]
sys.path.insert(0, sys.argv[2])
import patch_fluidd_box as base

def atomic_write(path, text):
    d = os.path.dirname(path) or "."
    fd, tmp = tempfile.mkstemp(prefix=".qd-tmp-", dir=d)
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
        f.write(text); f.flush(); os.fsync(f.fileno())
    try:
        os.chmod(tmp, (os.stat(path).st_mode & 0o777) if os.path.exists(path) else 0o644)
    except Exception:
        os.chmod(tmp, 0o644)
    os.replace(tmp, path)

def refs_bundle(html, fdir):
    m = re.search(r'src="(?:\./|/)?(assets/index-[\w-]+\.js)"', html)
    if not m:
        raise SystemExit("index.html does not reference a bundle")
    if not os.path.isfile(os.path.join(fdir, m.group(1))):
        raise SystemExit("index.html references missing bundle: %s" % m.group(1))
    return m.group(1)

# 1) factory backup of index.html: refresh it when the live page has no markers
#    (e.g. after a Qidi firmware update installed a new index.html + bundle)
ip = os.path.join(fdir, "index.html")
fbak = ip + ".factory.bak"
cur = open(ip, encoding="utf-8", newline="").read()
start, end = "<!--qidi-sw-autoupdate-->", "<!--/qidi-sw-autoupdate-->"
def has_markers(t):
    return (start in t) or ("qidi_box_widget" in t)
clean_cur = cur
while start in clean_cur and end in clean_cur:
    a = clean_cur.index(start); b = clean_cur.index(end, a) + len(end)
    clean_cur = clean_cur[:a] + clean_cur[b:]
if "qidi_box_widget" in clean_cur:
    print("[WARN] index.html has a stale widget marker; keeping it in backup")
if (not os.path.exists(fbak)) or (not has_markers(cur)):
    had = os.path.exists(fbak)
    src_html = cur if not has_markers(cur) else clean_cur
    atomic_write(fbak, src_html)
    print("[OK] index.html factory backup %s" % ("refreshed" if had else "saved"))
# always start from the clean factory page (idempotent, no drift)
base_html = open(fbak, encoding="utf-8", newline="").read() if os.path.exists(fbak) else cur
html = base_html
while start in html and end in html:
    a = html.index(start); b = html.index(end, a) + len(end)
    html = html[:a] + html[b:]
refs_bundle(html, fdir)
# The reload helper keys on the bundle revision, which changes with every deploy.
script = (start + "<script>(function(){if(!('serviceWorker' in navigator))return;"
          "function rev(cb){fetch('/sw.js',{cache:'no-store'}).then(function(r){return r.text()})"
          ".then(function(t){var m=/\"revision\":\"(qdv2-[^\"]+)\"/.exec(t);cb(m?m[1]:'')})"
          ".catch(function(){cb('')})}"
          "navigator.serviceWorker.addEventListener('controllerchange',function(){"
          "rev(function(r){r=r||String(Date.now());"
          "if(sessionStorage.getItem('qidi_sw_reloaded')===r)return;"
          "sessionStorage.setItem('qidi_sw_reloaded',r);location.reload()})});"
          "if(navigator.serviceWorker.getRegistrations){"
          "navigator.serviceWorker.getRegistrations().then(function(rs){"
          "rs.forEach(function(r){r.update()})})}"
          "})();</script>" + end)
if "</body>" in html:
    html = html.replace("</body>", script + "\n</body>", 1)
else:
    html += script
refs_bundle(html, fdir)
atomic_write(ip, html)
print("[OK] index.html: auto-reload on new service worker (revision-keyed; close old tabs)")
# 2) sw.js: new SWs take over immediately instead of waiting for every tab to
#    close, and the index.html precache revision follows the patched page
#    (Workbox never refetches an entry whose revision is unchanged).
swp = os.path.join(fdir, "sw.js")
sw = open(swp, encoding="utf-8", newline="").read()
if base.is_original(sw):  # no bundle entry recognised, so no backup made yet
    atomic_write(swp + ".bak", sw)
if base.SW_BLOCK not in sw:
    sw += base.SW_BLOCK
rev = "qidi-html-" + hashlib.sha256(html.encode("utf-8")).hexdigest()[:10]
sw, n = re.subn(r'"revision":(?:null|"[^"]*"),"url":"index\.html"',
                '"revision":"%s","url":"index.html"' % rev, sw)
if n != 1:
    print("[WARN] sw.js: index.html precache entry not recognised (%d); "
          "hard-refresh open browsers after a deploy" % n)
atomic_write(swp, sw)
print("[OK] sw.js: skipWaiting + clients.claim, index.html revision %s" % rev)
PY
trap - ERR

echo "[OK] Done. Reopen Fluidd: dashboard card 'Control Box 1' now includes the dryer strip."
