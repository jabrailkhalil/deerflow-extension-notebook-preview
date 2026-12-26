// Run from the checked-out host frontend. Neither notebook goes through the Gateway.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const { DEERFLOW_EXTENSION_SOURCE, REPLAY_EVIDENCE } = process.env;
function fixture(name, sha) {
  const bytes = readFileSync(join(DEERFLOW_EXTENSION_SOURCE, ".github/scripts/plotlylab", name));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha);
  assert(!bytes.includes("replay_v1"));
  return bytes;
}
const old = fixture("zoo-old.ipynb", "aafd4543d4eda429119adecfb7706dfae9c4b01210cd1d35b97fce593a02aea4");
const fresh = fixture("zoo-new.ipynb", "6d4bd70ef099f07ab59e0b5543a867e6ab91f94eaa7957853c08458a75789029");
const data = book => book.cells[5].outputs[0].data;
function sample(value) {
  const book = JSON.parse(old);
  const [sf, la] = data(book)["application/vnd.plotly.v1+json"].data;
  assert.deepEqual([sf.name, sf.y, la.name, la.y], ["SF Zoo", [20, 14, 23], "LA Zoo", [12, 18, 29]]);
  la.y[1] = value;
  assert.deepEqual(data(book)["image/png"], data(JSON.parse(old))["image/png"]);
  return Buffer.from(JSON.stringify(book));
}

const browser = await chromium.launch();
const desktop = { width: 1440, height: 1280 };
const unexpected = [];
try {
  const page = await browser.newPage({
    viewport: desktop, deviceScaleFactor: 1.5, locale: "en-US", serviceWorkers: "block",
  });
  const workspace = page.locator("[data-replay-workspace]");
  const action = id => workspace.locator('button[data-action="' + id + '"]');
  const compare = action("compare");
  const single = action("single");
  const alert = workspace.locator('[role="alert"]');
  const local = new Set(["http://localhost:3000", "http://127.0.0.1:3000", "http://127.0.0.1:8001"]);
  // The workspace makes background requests. Block uploads and watch for notebook
  // names, payloads, and distinctive content even on unrelated routes.
  const markers = /\.ipynb|orangutans|versicolor|REPLAY_SEED|nbformat|replay-invalid-probe|single_private_probe|iVBORw0KGgo|multipart\/form-data|application\/x-ipynb/i;
  const roots = [old, fresh, sample(13)].map(b => b.subarray(0, 24).toString("base64"));
  function hasFile(bytes) {
    if (!bytes) return false;
    if (bytes.length > 8192) return true;
    const value = bytes.toString();
    return markers.test(value) || roots.some(start => value.includes(start));
  }
  await page.context().route(/^https?:/, route => {
    const req = route.request();
    const u = new URL(req.url());
    if (!local.has(u.origin) || /\/uploads(?:\/|$)/.test(u.pathname) ||
        hasFile(decodeURIComponent(u.href)) || hasFile(req.headers()["content-type"]) ||
        hasFile(req.postDataBuffer())) {
      unexpected.push([req.method(), u.origin, u.pathname.slice(0, 80)]);
      return route.abort();
    }
    return route.continue();
  });
  await page.routeWebSocket(u => !local.has(u.origin.replace(/^ws/, "http")), ws => {
    unexpected.push("external socket " + new URL(ws.url()).origin);
    return ws.close();
  });
  page.on("websocket", ws => {
    ws.on("framesent", ({ payload }) => {
      if (hasFile(payload)) unexpected.push("notebook in socket frame");
    });
  });
  async function shot(locator, name) {
    if (!REPLAY_EVIDENCE) return;
    await page.evaluate(() => document.fonts.ready);
    await locator.screenshot({ path: join(REPLAY_EVIDENCE, name + ".png"), animations: "disabled" });
  }
  async function pick(side, name, buffer) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), action(side).click()]);
    assert.equal(await chooser.element().getAttribute("data-pick"), side);
    await chooser.setFiles({ name, mimeType: "application/x-ipynb+json", buffer });
  }
  async function open(name, bytes, state = "different") {
    await pick("first", "zoo-old.ipynb", old);
    assert(await compare.isDisabled());
    await pick("second", name, bytes);
    if (name === "zoo-new.ipynb") {
      await action("swap").click();
      assert.equal(await action("first").locator("bdi").textContent(), name);
      await action("swap").click();
      assert.equal(await action("first").locator("bdi").textContent(), "zoo-old.ipynb");
    }
    await compare.click();
    const panel = workspace.locator('.comparison[data-replay-state="' + state + '"]');
    await panel.waitFor({ timeout: 15000 });
    assert(await action("reset").isVisible());
    return panel;
  }
  async function reset() {
    await action("reset").click();
    await compare.waitFor();
    assert(await compare.isDisabled());
    assert(await single.isDisabled());
    assert.equal(await workspace.locator("[data-single-review]").count(), 0);
    assert.equal(await workspace.locator("button[data-ready=false]").count(), 2);
    assert.equal(await workspace.locator("[data-replay-state]").count(), 0);
    assert.deepEqual(await workspace.locator("input[data-pick]").evaluateAll(
      inputs => inputs.map(input => input.files.length)), [0, 0]);
    assert.deepEqual(unexpected, []);
  }

  await page.goto("http://localhost:3000/workspace/extensions/notebook-preview/replay",
    { waitUntil: "domcontentloaded", timeout: 180000 });
  try {
    await workspace.waitFor({ timeout: 90000 });
  } catch (error) {
    console.log("Workspace", new URL(page.url()).pathname, await page.locator("body").innerText().then(s => s.slice(0, 360)), unexpected);
    throw error;
  }
  await compare.waitFor();
  assert(await compare.isDisabled());
  assert(await single.isDisabled());
  await shot(workspace, "start");
  console.log("Chromium", browser.version(), "Notebook Replay workspace ready");

  for (const [value, peak, leader, winner] of [
    [18, "presentation", "stable", "LA Zoo 18"],
    [13, "stable", "changed", "SF Zoo 14"],
    [14, "stable", "tie", "SF Zoo 14 · LA Zoo 14"],
    [17, "stable", "stable", "LA Zoo 17"],
    [30, "changed", "stable", "LA Zoo 30"],
  ]) {
    const panel = value === 18 ? await open("zoo-new.ipynb", fresh)
      : await open("zoo-" + value + ".ipynb", sample(value));
    const cell = panel.locator(".compare-cell").filter({
      has: page.locator("button[data-action=jump]", { hasText: /^Cell 6\b/ }),
    });
    const chart = cell.locator("[data-source=plotly]");
    const leaders = cell.locator("[data-leaders]");
    assert.equal(await panel.locator("[data-leader-summary]").count(), leader === "stable" ? 0 : 1);
    if (leader !== "stable") {
      const summary = panel.locator("[data-leader-summary]");
      assert.deepEqual(await summary.locator("bdi").allTextContents(), value === 13
        ? ["orangutans", "LA Zoo", "SF Zoo"] : ["orangutans", "LA Zoo", "SF Zoo", "LA Zoo"]);
      assert.equal(await summary.locator("[data-same-png]").innerText(), "Saved PNG unchanged");
    }
    assert.equal(await chart.getAttribute("data-native"), peak);
    assert.equal(await leaders.getAttribute("data-leaders"), leader);
    assert.equal(await leaders.locator("[data-leader-count]").textContent(), leader === "stable" ? "0 / 3" : "1 / 3");
    const rows = leaders.locator("[data-leader-row]");
    assert.deepEqual(await rows.evaluateAll(items => items.map(el => el.dataset.leaderRow)), ["stable", leader, "stable"]);
    const row = leaders.locator('[data-key-index="1"]');
    assert(await row.isVisible());
    assert.equal(await row.locator("[data-key]").textContent(), "orangutans");
    assert.equal(await row.locator("[data-before]").textContent(), "LA Zoo 18");
    assert.equal(await row.locator("[data-after]").textContent(), winner);
    if (value === 13) {
      for (const [name, size] of [["comparison", desktop], ["mobile", { width: 390, height: 1100 }]]) {
        await page.setViewportSize(size);
        await panel.evaluate(el => { el.scrollTop = 0; });
        if (name === "mobile") await panel.evaluate(el => {
          el.scrollTop = el.querySelector(".compare-head").offsetTop - el.querySelector(".compare-bar").offsetHeight - 8;
        });
        assert(await row.evaluate(el => {
          const box = el.getBoundingClientRect();
          const panel = el.closest(".comparison").getBoundingClientRect();
          return box.top >= panel.top && box.bottom <= panel.bottom &&
            box.left >= panel.left && box.right <= panel.right;
        }), "Category result clipped in " + name);
        await shot(panel, name);
      }
      await page.setViewportSize(desktop);
    }
    await chart.locator("select[data-series]").selectOption({ index: 1 });
    assert.deepEqual(await chart.locator(".readings b").allTextContents(),
      ["monkeys", value === 30 ? "orangutans" : "monkeys"]);
    console.log("LA Zoo", value, "series", peak, "category", leader, "leader(s)", winner);
    await reset();
  }

  const differentImage = JSON.parse(fresh);
  data(differentImage)["application/vnd.plotly.v1+json"].data[1].y[1] = 13;
  const both = await open("changed-raster.ipynb", Buffer.from(JSON.stringify(differentImage)));
  assert.equal(await both.locator("[data-leaders=changed]").count(), 1);
  assert.equal(await both.locator("[data-same-png]").count(), 0);
  await reset();
  const stacked = JSON.parse(old);
  data(stacked)["application/vnd.plotly.v1+json"].layout.barmode = "stack";
  const changedLayout = await open("stack.ipynb", Buffer.from(JSON.stringify(stacked)));
  assert.equal(await changedLayout.locator("[data-native=review]").count(), 1);
  assert.equal(await changedLayout.locator("[data-leaders], [data-leader-summary]").count(), 0);
  await reset();
  console.log("Changed raster and changed bar layout controls passed.");

  const reports = ["first", "second"].map(side =>
    readFileSync(join(DEERFLOW_EXTENSION_SOURCE, ".github/scripts/reports", "iris-" + side + ".ipynb")));
  assert.deepEqual(reports.map(b => createHash("sha256").update(b).digest("hex")), [
    "6587b9b971e54079f44a366b3fd68769cc2547bbc2de3400303fd23ab7cb27b5",
    "34ed5a99c809b2493dfac65389e5c33fd547995ffc24e032b0c5a194361cf9a0",
  ]);
  for (const reverse of [false,true]) {
    await pick("first", "iris-first.ipynb", reports[0]);
    await pick("second", "iris-second.ipynb", reports[1]);
    if (reverse) await action("swap").click();
    await compare.click();
    const panel = workspace.locator('.comparison[data-replay-state="different"]');
    await panel.waitFor({ timeout: 15000 });
    const recall = panel.locator("[data-classification]");
    assert.equal(await recall.locator("[data-accuracy]").textContent(), "Same printed accuracy · 0.93");
    const lower = reverse ? "virginica" : "versicolor";
    assert.equal(await panel.locator("[data-recall-summary] bdi").textContent(), lower);
    assert.equal(await recall.locator("[data-recall=lower] bdi").textContent(), lower);
    assert.deepEqual(await recall.locator("[data-delta]").allTextContents(),
      reverse ? ["—", "+0.13", "−0.13"] : ["—", "−0.13", "+0.13"]);
    const floor = recall.locator("[data-recall-floor]");
    assert.equal(await floor.inputValue(),"");
    await floor.fill("0.80");
    assert.equal(await recall.locator("output").textContent(),"Yes → Yes");
    await floor.fill("0.85");
    assert.equal(await recall.locator("output").textContent(),reverse ? "No → Yes" : "Yes → No");
    assert.equal(await recall.locator("td small").count(),1);
    if (!reverse) {
      for (const [name,size] of [["recall",desktop],["recall-mobile",{width:390,height:1100}]]) {
        await page.setViewportSize(size);
        await panel.evaluate(el => { el.scrollTop=0; });
        assert(await recall.evaluate(el => {
          const box = el.querySelector("table").getBoundingClientRect();
          const card = el.getBoundingClientRect();
          return box.left>=card.left-1 && box.right<=card.right+1 && el.scrollWidth<=el.clientWidth+1;
        }), "Recall table clipped on " + name);
        await shot(panel,name);
      }
      await page.setViewportSize(desktop);
    }
    await floor.fill("1.2");
    assert.equal(await floor.getAttribute("aria-invalid"),"true");
    assert.equal(await recall.locator("td small").count(),0);
    await reset();
  }
  console.log("Iris paired report checks passed in both directions. Equal boundary, floor crossing and reset verified.");

  // Synthetic counts. Both matrices score 42/45 with identical supports, but
  // the second has three equal recalls and cannot produce the printed rows.
  const report = [
    "              precision    recall  f1-score   support", "",
    "           0       1.00      1.00      1.00        15",
    "           1       0.88      0.93      0.90        15",
    "           2       0.93      0.87      0.90        15", "",
    "    accuracy                           0.93        45",
    "   macro avg       0.93      0.93      0.93        45",
    "weighted avg       0.93      0.93      0.93        45", ""
  ].join("\n");
  const code = (source, text, count) => ({
    cell_type:"code", source, execution_count:count, metadata:{},
    outputs:text ? [{output_type:"stream", name:"stdout", text}] : [],
  });
  async function checkOne(matrix, saved=report, other="y_pred") {
    const bytes = Buffer.from(JSON.stringify({
      nbformat:4, nbformat_minor:4, metadata:{kernelspec:{name:"python3", language:"python", display_name:"Python 3"}},
      cells:[
        {cell_type:"markdown", metadata:{}, source:"<img src='/single_private_probe'>"},
        code("print(confusion_matrix(y_test, y_pred))", matrix, 1),
        code("print(classification_report(y_test, "+other+"))", saved, 2),
      ],
    }));
    await pick("first", "single-control.ipynb", bytes);
    assert(await compare.isDisabled());
    assert(await single.isEnabled());
    await single.click();
    const panel = workspace.locator('[data-single-review="ready"]');
    await panel.waitFor({timeout:15000});
    assert.equal(await panel.locator("img,iframe,script").count(),0);
    return panel;
  }
  const aligned = "[[15 0 0]\n [0 14 1]\n [0 2 13]]\n";
  const inconsistent = "[[14 1 0]\n [0 14 1]\n [1 0 14]]\n";
  const compatible = await checkOne(aligned);
  assert.equal(await compatible.locator("[data-single-pair=compatible]").count(),1);
  await reset();
  const conflict = await checkOne(inconsistent);
  const direct = conflict.locator("[data-single-pair=conflict]");
  assert.equal(await direct.count(),1);
  assert.deepEqual(await direct.locator("b").allTextContents(),["42 / 45","0.93"]);
  assert.deepEqual(await direct.locator("small").allTextContents(),["Matrix · Cell 2","Report accuracy · Cell 3"]);
  assert.match(await direct.innerText(),/printed recall/);
  await shot(conflict, "single-conflict");
  await page.setViewportSize({width:390,height:1100});
  assert(await conflict.evaluate(el => el.scrollWidth <= el.clientWidth+1), "Single review overflow");
  await shot(conflict, "single-mobile");
  await page.setViewportSize(desktop);
  await reset();

  // Different variable names require explicit manual pairing. A changed
  // selection clears the old result even before another comparison.
  const manual = await checkOne(inconsistent,report,"other_predictions");
  const matrixSelect = manual.locator("[data-block=matrix]");
  const reportSelect = manual.locator("[data-block=report]");
  const checkSelected = action("check-selected");
  assert.equal(await manual.locator("[data-single-pair]").count(),0);
  assert.equal(await matrixSelect.inputValue(),"");
  assert.equal(await reportSelect.inputValue(),"");
  await matrixSelect.selectOption({index:1});
  assert(await checkSelected.isDisabled());
  await reportSelect.selectOption({index:1});
  assert.equal(await manual.locator("[data-single-pair]").count(),0);
  await checkSelected.click();
  assert.equal(await manual.locator("[data-manual-result] [data-single-pair=conflict]").count(),1);
  await matrixSelect.selectOption("");
  assert.equal(await manual.locator("[data-single-pair]").count(),0);
  assert(await checkSelected.isDisabled());
  await reset();
  const absent = await checkOne(aligned,"");
  assert.equal(await absent.locator("[data-single-pair]").count(),0);
  assert.match(await absent.innerText(),/Missing saved outputs in cells 3/);
  await reset();
  const reportOnly = await checkOne("");
  assert.equal(await reportOnly.locator("[data-single-pair]").count(),0);
  assert.match(await reportOnly.locator("[data-report-bounds]").innerText(),/42 \/ 45/);
  await reset();
  const pending = await checkOne("training log\n"+aligned);
  assert.equal(await pending.locator("[data-single-pair]").count(),0);
  assert.equal(await pending.locator("[data-block=matrix]").inputValue(),"");
  await reset();
  console.log("Single notebook conflicts, explicit pairing, missing evidence and reset passed.");

  // The same names and saved numbers appear on both sides of the middle
  // cell. Changing the predictions there must prevent an automatic finding.
  const matrixSource = "print(confusion_matrix(y_test, y_pred))";
  const reportSource = "print(classification_report(y_test, y_pred))";
  async function checkBridge(middle, reportRun) {
    const bytes = Buffer.from(JSON.stringify({
      nbformat:4, nbformat_minor:4, metadata:{kernelspec:{name:"python3", language:"python", display_name:"Python 3"}},
      cells:[
        code(matrixSource, "[[12 3 0]\n [0 14 1]\n [2 1 12]]\n", 7),
        middle,
        code(reportSource, report, reportRun),
      ],
    }));
    await pick("first", "iris-evaluation.ipynb", bytes);
    await single.click();
    const panel = workspace.locator('[data-single-review="ready"]');
    await panel.waitFor({timeout:15000});
    return panel;
  }
  const bridge = await checkBridge({cell_type:"markdown", metadata:{}, source:"## Classification report"}, 8);
  const mismatch = bridge.locator("[data-single-pair=conflict]");
  assert.deepEqual(await mismatch.locator("b").allTextContents(), ["38 / 45", "0.93"]);
  assert.match(await mismatch.innerText(), /diagonal total disagrees/);
  const link = mismatch.locator("[data-auto-link=bridge]");
  assert.deepEqual(await link.locator("code").allTextContents(), ["y_test", "y_pred"]);
  assert.match(await link.innerText(), /1 intervening cell/);
  assert.match(await link.innerText(), /Cell 1 \(execution 7\) → Cell 3 \(execution 8\)/);
  assert(await link.locator("pre").first().isHidden());
  await link.locator("summary").click();
  assert.deepEqual(await link.locator("pre").allTextContents(), [matrixSource, reportSource]);
  for (const [name,size] of [["bridge",desktop],["bridge-mobile",{width:390,height:1100}]]) {
    await page.setViewportSize(size);
    assert(await link.evaluate(el => {
      const box = el.getBoundingClientRect();
      const panel = el.closest("[data-single-review]");
      const bounds = panel.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom + 1 &&
        panel.scrollWidth <= panel.clientWidth + 1 && [...el.querySelectorAll("pre")].every(pre =>
          pre.clientHeight > 0 && pre.scrollWidth <= pre.clientWidth + 1);
    }), "Link or code clipped on " + name);
    await shot(bridge, name);
  }
  await page.setViewportSize(desktop);
  await reset();
  for (const [middleRun, reportRun] of [[null, 8], [8, 9]]) {
    const rebound = await checkBridge(code("y_pred = other_predictions", "", middleRun), reportRun);
    assert.equal(await rebound.locator("[data-single-pair], [data-auto-link]").count(), 0);
    assert.match(await rebound.innerText(), /No tables were paired automatically/);
    assert.equal(await rebound.locator("[data-block=matrix]").inputValue(), "");
    assert.equal(await rebound.locator("[data-block=report]").inputValue(), "");
    await reset();
  }
  console.log("Cross-cell link and rebind controls passed.");

  // Both reports have identical numbers. The variable names are the only
  // way to tell which matrix belongs to each classification report.
  const savedMatrix = (key,n,repr) => ({
    ...code("cm_" + key + " = confusion_matrix(y_test, pred_" + key + ")\ncm_" + key, "", n),
    outputs:[{output_type:"execute_result",execution_count:n,metadata:{},data:{"text/plain":repr}}],
  });
  const runs=Buffer.from(JSON.stringify({
    nbformat:4, nbformat_minor:4, metadata:{language_info:{name:"python"}},
    cells:[
      savedMatrix("a",8,"array([[15,0,0], [0,14,1], [0,2,13]])"),
      savedMatrix("b",9,"array([[14,1,0], [0,14,1], [1,0,14]])"),
      code("print(classification_report(y_test, pred_a))",report,10),
      code("print(classification_report(y_test, pred_b))",report,11),
    ],
  }));
  await pick("first","interleaved.ipynb",runs);
  await single.click();
  const paired=workspace.locator('[data-single-review="ready"]');
  await paired.waitFor({timeout:15000});
  for(const [status,key,m,r] of [["compatible","a",1,3],["conflict","b",2,4]]){
    const match=paired.locator("[data-single-pair="+status+"]");
    assert.deepEqual(await match.locator("small").allTextContents(),["Matrix · Cell "+m,"Report accuracy · Cell "+r]);
    assert.deepEqual(await match.locator("[data-auto-link] code").allTextContents(),["y_test","pred_"+key]);
  }
  await shot(paired, "interleaved");
  await reset();
  console.log("Independent interleaved model links passed.");

  // The matrix predates seven intervening cells. Keep both saved tables
  // and every execution count identical when replacing one read-only step.
  const heading = source => ({cell_type:"markdown", metadata:{}, source});
  const producer = "cm = confusion_matrix(y_test, y_pred)";
  const display = "print(cm)";
  for (const reassign of [false, true]) {
    const cells = [
      code(producer, "", 12),
      heading("## Evaluation"),
      code("from sklearn.metrics import accuracy_score", "", 13),
      code("score = accuracy_score(y_test, y_pred)", "", 14),
      code("print(score)", "0.9333333333333333\n", 15),
      heading("## Classification metrics"),
      code(reassign ? "y_pred = other_predictions" : "from sklearn.metrics import classification_report", "", 16),
      heading("## Confusion matrix"),
      code(display, inconsistent, 17),
      heading("## Classification report"),
      code(reportSource, report, 18),
    ];
    await pick("first", "delayed-matrix.ipynb", Buffer.from(JSON.stringify({
      nbformat:4, nbformat_minor:4, metadata:{language_info:{name:"python"}}, cells,
    })));
    await single.click();
    const panel = workspace.locator('[data-single-review="ready"]');
    await panel.waitFor({timeout:15000});
    if (reassign) {
      assert.equal(await panel.locator("[data-single-pair], [data-auto-link]").count(), 0);
      assert.match(await panel.innerText(), /No tables were paired automatically/);
      for (const kind of ["matrix", "report"]) {
        const menu = panel.locator("[data-block=" + kind + "]");
        assert.equal(await menu.locator("option").count(), 2);
        assert.equal(await menu.inputValue(), "");
      }
    } else {
      const card = panel.locator("[data-single-pair=conflict]");
      assert.deepEqual(await card.locator("small").allTextContents(), ["Matrix · Cell 9", "Report accuracy · Cell 11"]);
      const evidence = card.locator("[data-auto-link]");
      assert.equal(await evidence.count(), 1);
      await evidence.locator("summary", {hasText:"View saved code"}).click();
      const excerpts = await evidence.locator("pre:visible").allTextContents();
      const required = [producer, display, reportSource];
      assert.deepEqual(excerpts.filter(source => required.includes(source)), required);
      assert.doesNotMatch(await evidence.locator("details").innerText(), /\bCell (?:2|6|8|10)\b/);
      assert(excerpts.every(source => cells.some(cell => cell.cell_type === "code" && cell.source === source)));
      await shot(panel, "delayed-matrix");
    }
    await reset();
  }
  console.log("Delayed matrix source and reassignment controls passed.");

  // The reader can inspect both saved tables before choosing to compare them.
  // Adjacent cells with two null counters provide no execution order.
  {
    await pick("first", "missing-order.ipynb", Buffer.from(JSON.stringify({
      nbformat:4, nbformat_minor:4, metadata:{language_info:{name:"python"}},
      cells:[code(matrixSource, inconsistent, null), code(reportSource, report, null)],
    })));
    await single.click();
    const panel = workspace.locator('[data-single-review="ready"]');
    await panel.waitFor({timeout:15000});
    assert.equal(await panel.locator("[data-single-pair], [data-auto-link]").count(), 0);
    assert(await panel.locator("[data-order-issue=missing]").isVisible());
    assert(await checkSelected.isDisabled());
    await action("show-candidate").click();
    assert.deepEqual(await panel.locator(".nr-pickers pre:visible").allTextContents(),
      [matrixSource, inconsistent.trim(), reportSource, report.trim()]);
    assert.equal(await panel.locator("[data-single-pair], [data-auto-link]").count(), 0);
    assert(await checkSelected.isEnabled());
    await checkSelected.click();
    const card = panel.locator("[data-manual-result] [data-single-pair=conflict]");
    assert.deepEqual(await card.locator("small").allTextContents(), ["Matrix · Cell 1", "Report accuracy · Cell 2"]);
    assert.equal(await panel.locator("[data-auto-link]").count(), 0);
    await card.scrollIntoViewIfNeeded();
    await shot(panel, "missing-order");
    await reset();
  }
  {
    // A validated pair must not collapse another pair's order warning.
    await pick("first", "mixed-order.ipynb", Buffer.from(JSON.stringify({
      nbformat:4, nbformat_minor:4, metadata:{language_info:{name:"python"}},
      cells:[code(matrixSource+"\n"+reportSource, aligned+report, 1),
        code(matrixSource, inconsistent, null), code(reportSource, report, null)],
    })));
    await single.click();
    const panel = workspace.locator('[data-single-review="ready"]');
    await panel.waitFor({timeout:15000});
    assert.equal(await panel.locator("[data-auto-link=same]").count(), 1);
    assert(await panel.locator("[data-order-issue=missing]").isVisible());
    assert(await checkSelected.isDisabled());
    await reset();
  }
  console.log("Missing execution numbers require an explicit comparison.");

  const cleared = JSON.parse(fresh);
  for (const cell of cleared.cells.filter(c => c.cell_type === "code")) {
    cell.outputs = [];
    cell.execution_count = null;
  }
  const empty = await open("cleared.ipynb", Buffer.from(JSON.stringify(cleared)), "incomplete");
  assert.equal(await empty.locator("[data-native], [data-leaders]").count(), 0);
  await reset();

  const malformed = Buffer.from("replay-invalid-probe");
  const invalid = await open("broken.ipynb", malformed, "invalid");
  assert.equal(await invalid.locator("[data-native], [data-leaders]").count(), 0);
  await reset();
  await pick("first", "broken.ipynb", malformed);
  await pick("second", "zoo-new.ipynb", fresh);
  await compare.click();
  await alert.waitFor();
  assert((await alert.innerText()).trim());
  assert(await compare.isVisible());
  assert(await compare.isDisabled());
  for (const [name, bytes] of [["zoo.txt", old], ["large.ipynb", Buffer.alloc(8 * 1024 * 1024 + 1)]]) {
    await pick("first", "zoo-old.ipynb", old);
    await alert.waitFor({ state: "hidden" });
    await pick("first", name, bytes);
    await alert.waitFor();
    assert((await alert.innerText()).trim());
    assert(await compare.isDisabled());
  }
  assert.deepEqual(unexpected, []);
  console.log("Workspace checks passed for 5 plot pairs, cleared outputs, 4 invalid inputs and reset. No notebook traffic detected.");
} finally {
  await browser.close();
}
