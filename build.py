"""Package the article examples and the tagged Notebook Preview renderer for offline use."""
import base64
import json
from pathlib import Path
from hashlib import sha256

def b64(b):
    return base64.b64encode(b).decode()

def read(name):
    return Path(name).read_text(encoding="utf8")

files = [Path(name + ".ipynb").read_bytes() for name in ("loss", "cleared")]
a, b = [json.loads(data)["cells"][1] for data in files]
assert a["source"] == b["source"] and not b["outputs"]
assert [x["output_type"] for x in a["outputs"]] == ["stream", "display_data"]
assert "Best epoch 4 (validation loss 0.31)" in "".join(a["outputs"][0]["text"])
html = read("template.html")
for needle, content in {
    "@FILES@": json.dumps([b64(data) for data in files]),
    "@VIEWER@": b64(read("index.mjs").encode()),
    "@PARSER@": b64(read("parse.mjs").encode()),
    "@LICENSE@": read("LICENSE"),
}.items():
    assert html.count(needle) == 1
    html = html.replace(needle, content)
Path("Notebook-Preview.html").write_bytes(html.encode())
print(sha256(html.encode()).hexdigest())
