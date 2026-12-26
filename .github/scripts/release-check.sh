#!/usr/bin/env bash
# Isolated Chromium pilot. The host runner already installed the candidate.
set -euo pipefail

test "$PWD" = "$DEERFLOW_HOST_DIR/backend"
test "$(git -C "$DEERFLOW_HOST_DIR" rev-parse HEAD)" = "$DEERFLOW_HOST_SHA"
probe="$DEERFLOW_EXTENSION_SOURCE/.github/scripts"
frontend="$DEERFLOW_HOST_DIR/frontend"
scratch=$(mktemp -d)

"$DEERFLOW_PYTHON" -I - "$DEERFLOW_WHEEL" <<'PY'
from hashlib import sha256
from importlib.metadata import distribution
from email.parser import BytesParser
from pathlib import Path
import sys
import zipfile

wheel = Path(sys.argv[1])
dist = distribution("deerflow-extension-notebook-preview")
with zipfile.ZipFile(wheel) as archive:
    (metadata,) = [p for p in archive.namelist() if p.endswith(".dist-info/METADATA")]
    assert dist.version == BytesParser().parsebytes(archive.read(metadata))["Version"]
    names = {p for p in archive.namelist() if p.startswith("deerflow_extension_notebook_preview/") and not p.endswith("/")}
    assert "deerflow_extension_notebook_preview/static/dist/replay.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/workspace.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/classification.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/single.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/links.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/trace.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/metric-path.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/example-notes.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/interval.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/operands.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/precomputed.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/scorecard.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/vector-path.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/heatmap.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/walkthrough.mjs" in names
    assert "deerflow_extension_notebook_preview/static/dist/single-view.mjs" in names
    for name in sorted(names):
        installed = dist.locate_file(name).resolve()
        assert installed.is_relative_to(Path(sys.prefix).resolve()), installed
        assert archive.read(name) == installed.read_bytes(), name
print("Matched", len(names), "installed package files to", wheel.name, sha256(wheel.read_bytes()).hexdigest())
PY

# Use the host lockfile. Only the toolchain and browser live in the temp directory.
export NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_BROWSERS_PATH="$scratch/browsers"
npm install --prefix "$scratch" --no-audit --no-fund --no-save node@24.12.0 pnpm@10.26.2
export PATH="$scratch/node_modules/.bin:$PATH"
(
  cd "$frontend"
  node --version
  pnpm --version
  pnpm install --frozen-lockfile --reporter=append-only
  pnpm exec playwright install chromium
)
# The upstream Gateway runs with a disposable config on loopback.
export DEER_FLOW_AUTH_DISABLED=1 SKIP_ENV_VALIDATION=1
export DEER_FLOW_TRUSTED_ORIGINS=http://localhost:3000
export DEER_FLOW_INTERNAL_GATEWAY_BASE_URL=http://127.0.0.1:8001
AUTH_JWT_SECRET=$(openssl rand -hex 32)
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
export AUTH_JWT_SECRET BETTER_AUTH_SECRET
setsid "$DEERFLOW_PYTHON" "$probe/gateway.py" > "$scratch/gateway" 2>&1 &
gateway=$!
cd "$frontend"
setsid pnpm exec next dev --hostname 127.0.0.1 --port 3000 > "$scratch/frontend" 2>&1 &
viewer=$!
cleanup() {
  kill -- "-$viewer" "-$gateway" 2>/dev/null || true
  wait "$viewer" "$gateway" 2>/dev/null || true
}
trap cleanup EXIT
for _ in {1..100}; do
  if curl --max-time 5 -fs http://127.0.0.1:8001/health >/dev/null &&
     curl --max-time 30 -s http://127.0.0.1:3000/api/plugins >/dev/null; then
    node --input-type=module < "$probe/workspace.mjs"
    # Keep page support distinct from the artifact panel release requirement.
    # Only diagnose this known old contract early, never infer a pass from source.
    if [[ "$DEERFLOW_HOST_SHA" == "58fc5bd5b8e6ea46538e9481ba06ca2a46e14e2a" ]] &&
       [[ -f src/core/extensions/contracts.ts ]] &&
       ! grep -qw artifactPreviews src/core/extensions/contracts.ts; then
      echo "UNSUPPORTED_PANEL: DeerFlow 2.2.0 has no artifactPreviews API. Local Replay passed." >&2
      exit 1
    fi
    node --input-type=module < "$probe/replay.mjs"
    exit 0
  fi
  kill -0 "$gateway" "$viewer" 2>/dev/null || break
  sleep 2
done
echo "Loopback Gateway or Next failed to start." >&2
tail -n 25 "$scratch/gateway" "$scratch/frontend" >&2
exit 1
