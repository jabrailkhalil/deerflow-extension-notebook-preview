// Run from the checked-out host frontend. Playwright comes from its lockfile.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const fixtures = process.env.DEERFLOW_EXTENSION_SOURCE + "/.github/scripts/plotlylab/";
function load(name, sha) {
  const bytes = readFileSync(fixtures + name);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha);
  assert(!bytes.includes("replay_v1"));
  return bytes;
}
const old = load("zoo-old.ipynb", "aafd4543d4eda429119adecfb7706dfae9c4b01210cd1d35b97fce593a02aea4");
const fresh = load("zoo-new.ipynb", "6d4bd70ef099f07ab59e0b5543a867e6ab91f94eaa7957853c08458a75789029");
const data = (book) => book.cells[5].outputs[0].data;
const plot = (book) => data(book)["application/vnd.plotly.v1+json"].data;
const png = (book) => data(book)["image/png"];
const original = JSON.parse(old);
const later = JSON.parse(fresh);
for (const book of [original, later]) {
  const points = plot(book).map(({ name, x, y }) => [name, x, y]);
  assert.deepEqual(points, [
    ["SF Zoo", ["giraffes", "orangutans", "monkeys"], [20, 14, 23]],
    ["LA Zoo", ["giraffes", "orangutans", "monkeys"], [12, 18, 29]],
  ]);
}
// Change exactly one saved sample, without touching the old raster or source.
const moved = structuredClone(original);
plot(moved)[1].y[1] = 30;
assert.deepEqual(png(moved), png(original));
const cleared = structuredClone(later);
for (const cell of cleared.cells.filter(c => c.cell_type === "code")) {
  cell.outputs = [];
  cell.execution_count = null;
}

const browser = await chromium.launch();
const api = "http://127.0.0.1:8001/api/threads";
const thread = "notebook-" + randomUUID();
const endpoint = api + "/" + thread;
const mimeType = "application/x-ipynb+json";
const requests = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1100 }, locale: "en-US" });
  const allowed = new Set(["http://localhost:3000", "http://127.0.0.1:3000", "http://127.0.0.1:8001"]);
  await page.route(url => /^https?:$/.test(url.protocol) && !allowed.has(url.origin), route => {
    requests.push("external " + new URL(route.request().url()).origin);
    return route.abort();
  });
  const create = await page.request.post(api, { data: { thread_id: thread } });
  assert(create.ok(), "thread creation failed");
  const upload = await page.request.post(endpoint + "/uploads", {
    multipart: { files: { name: "zoo-old.ipynb", mimeType, buffer: old } },
  });
  assert(upload.ok(), "upload failed");
  const path = (await upload.json()).files[0].virtual_path;
  assert(path.endsWith("zoo-old.ipynb"));
  const query = new URLSearchParams({ thread_id: thread, path });
  await page.goto("http://localhost:3000/artifacts/view?" + query, {
    waitUntil: "domcontentloaded", timeout: 180000,
  });
  const replay = page.locator("button[data-action=replay]");
  await replay.waitFor({ timeout: 90000 });
  const saved = page.locator(".nb img").first();
  await saved.scrollIntoViewIfNeeded();
  assert.deepEqual(await saved.evaluate(async el => {
    await el.decode();
    return [el.naturalWidth, el.naturalHeight];
  }), [713, 450]);
  const dimensions = await page.evaluate(async base64 => {
    const img = new Image();
    img.src = "data:image/png;base64," + base64;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, [png(later)].flat().join(""));
  assert.deepEqual(dimensions, [1152, 450]);
  console.log("Chromium", browser.version(), "Plotly cell 6, 713x450 -> 1152x450");

  page.context().on("request", req => {
    const url = new URL(req.url());
    if (!/^https?:$/.test(url.protocol)) return;
    if (!["GET", "HEAD"].includes(req.method()) || /uploads|\.ipynb/.test(url.pathname)) {
      requests.push([req.method(), url.pathname]);
    }
  });

  async function compare(name, buffer, expected) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), replay.click()]);
    assert(await chooser.element().evaluate(el => el.matches("input[data-replay]")));
    await chooser.setFiles({ name, mimeType, buffer });
    const state = expected === "incomplete" ? "incomplete" : "different";
    const panel = page.locator('.nb .comparison[data-replay-state="' + state + '"]');
    await panel.waitFor({ timeout: 15000 });
    if (state === "incomplete") {
      assert.equal(await panel.locator("[data-native]").count(), 0);
      console.log("Cleared outputs: incomplete, no verdict on the chart");
    } else {
      const row = panel.locator(".compare-cell").filter({
        has: page.locator("button[data-action=jump]", { hasText: /^Cell 6\b/ }),
      });
      const block = row.locator("[data-source=plotly]");
      await block.waitFor();
      assert.equal(await block.getAttribute("data-native"), expected);
      const series = block.locator("select[data-series]");
      assert.deepEqual(await series.locator("option").allTextContents(), ["SF Zoo", "LA Zoo"]);
      for (const index of [0, 1]) {
        await series.selectOption({ index });
        const flip = expected === "changed" && index === 1;
        const peaks = await block.locator(".readings b").allTextContents();
        assert.deepEqual(peaks, ["monkeys", flip ? "orangutans" : "monkeys"]);
        const canvas = block.locator("canvas[data-plot]");
        assert(await canvas.isVisible());
        assert((await canvas.getAttribute("aria-label")).includes(peaks.join(" → ")));
        assert(await canvas.evaluate(el => {
          const image = el.getContext("2d").getImageData(0, 0, el.width, el.height);
          return new Set(new Uint32Array(image.data.buffer)).size > 3;
        }));
        await block.locator("details summary").click();
        const table = block.locator("details table");
        assert(await table.isVisible());
        const values = await table.locator("td").allTextContents();
        if (flip) assert.deepEqual(values, ["orangutans", "18", "30"]);
        else assert.deepEqual(values, plot(original)[index].x.flatMap((x, i) => {
          const y = String(plot(original)[index].y[i]);
          return [x, y, y];
        }));
        await block.locator("details summary").click();
        console.log(name, expected, plot(original)[index].name, peaks.join(" -> "), values.join(" "));
      }
    }
    await panel.locator("button[data-action=back]").click();
    await replay.waitFor();
    assert.equal(await page.locator("[data-replay-state]").count(), 0);
    assert.deepEqual(requests, [], "unexpected traffic during local comparison");
  }
  await compare("zoo-new.ipynb", fresh, "presentation");
  await compare("one-sample.ipynb", Buffer.from(JSON.stringify(moved)), "changed");
  await compare("cleared.ipynb", Buffer.from(JSON.stringify(cleared)), "incomplete");
  const stored = await page.request.get(endpoint + "/artifacts" + path);
  assert(stored.ok() && (await stored.body()).equals(old), "original upload changed");
  const listing = await page.request.get(endpoint + "/uploads/list");
  assert(listing.ok());
  assert.deepEqual((await listing.json()).files.map(f => f.filename), ["zoo-old.ipynb"]);
  assert.deepEqual(requests, []);
  console.log("3 Replay checks passed. One unchanged Gateway upload, no browser writes or external requests.");
} finally {
  await browser.close();
}
