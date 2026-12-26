import {test} from "node:test";
import assert from "node:assert/strict";
import {review,compare} from "../deerflow_extension_notebook_preview/static/dist/single.mjs";
import {cases} from "./printed-controls.mjs";

const data = cases();
const fixture = id => structuredClone(data.find(c=>c.id===id).book);
for (const {id,expect,book} of data) test("saved tables / "+id,()=>{
  const {checked,matrices,reports}=review(book);
  if (expect==="no-auto" || expect==="no-comparison") {
    assert.equal(checked.length,0);
    if(expect==="no-comparison") assert.equal(matrices.length*reports.length,0);
    return;
  }
  assert.equal(checked.length,1);
  const [p]=checked;
  assert.equal(Boolean(p.accuracyConflict||p.supportConflict||p.recallConflict),expect==="conflict");
  // The precision-only fixture preserves accuracy, support and recall but
  // its predicted counts cannot reproduce the matrix columns.
  assert.equal(p.conflict,expect==="conflict" || id==="only-precision-changed");
  assert.equal(p.reportAccuracy===null,expect==="partial");
  if(expect==="partial")assert.equal(p.accuracyConflict,null);
});

test("inconsistent language, hidden assignments and incomplete scans never auto-pair",()=>{
  const b=fixture("wrong-accuracy");
  b.metadata.language_info={name:"python"};
  b.metadata.kernelspec.language="julia";
  assert.equal(review(b).checked.length,0);
  b.metadata.kernelspec.language="python";
  b.cells[1].source="# comment\rpred=other\n"+b.cells[1].source;
  assert.equal(review(b).checked.length,0);
  const x=fixture("plain");
  x.cells.push(...Array(100).fill(x.cells[1]));
  const result=review(x);
  assert.equal(result.limited,true);
  assert.deepEqual(result.checked,[]);
});
test("the two decimal neighbours of 7 / 40 can both appear",()=>{
  const b=fixture("plain");
  b.cells[0].outputs[0].text="[[7 18]\n [15 0]]";
  b.cells[1].outputs[0].text="precision recall f1-score support\n\nA 0.32 0.28 0.30 25\nB 0.00 0.00 0.00 15\n\naccuracy 0.17 40\nmacro avg 0.16 0.14 0.15 40\nweighted avg 0.20 0.18 0.19 40";
  assert.equal(review(b).checked[0]?.conflict,false);
});
test("impossible precision denominators are not a second source of evidence",()=>{
  const b=fixture("plain");
  b.cells[0].outputs[0].text="[[1 0]\n [0 1]]";
  b.cells[1].outputs[0].text="precision recall f1-score support\n\nA 0.50 1.00 0.67 1\nB 0.50 1.00 0.67 1\n\naccuracy 1.00 2\nmacro avg 0.50 1.00 0.67 2\nweighted avg 0.50 1.00 0.67 2";
  assert.equal(review(b).reports.length,0);
});
test("a matrix repr plus mixed notebook logs need selection, not execution",()=>{
  const b=fixture("plain");
  b.cells[0].outputs=[{output_type:"execute_result",data:{"text/plain":"array([[8, 2],\n [1, 4]], dtype=int64)","text/html":"never"}}];
  b.cells[1].outputs[0].text="\x1b[32mprogress\x1b[0m\n"+b.cells[1].outputs[0].text;
  const x=review(b);
  assert.equal(x.checked.length,0);
  assert.equal(compare(x.matrices[0],x.reports[0])?.conflict,false);
});
test("micro average supplies no claim about accuracy",()=>{
  const b=fixture("plain");
  b.cells[1].outputs[0].text=b.cells[1].outputs[0].text.replace(/accuracy +0.80 +15/,"micro avg 0.80 0.80 0.80 15");
  const [pair]=review(b).checked;
  assert.equal(pair.reportAccuracy,null);
  assert.equal(pair.accuracyConflict,null);
  assert.equal(pair.recallConflict,false);
});
test("inconsistent legacy and micro summaries cannot be selected as evidence",()=>{
  const legacy=fixture("legacy-no-implicit-accuracy");
  const line=legacy.cells[1].outputs[0];
  line.text=line.text.replace(/(avg \/ total +0\.81 +)0\.80/,"$1"+"0.79");
  assert.equal(review(legacy).reports.length,0);
  const b=fixture("plain");
  const output=b.cells[1].outputs[0];
  output.text=output.text.replace(/accuracy +0.80 +15/,"micro avg 1.00 0.80 0.10 15");
  assert.equal(review(b).reports.length,0);
});
