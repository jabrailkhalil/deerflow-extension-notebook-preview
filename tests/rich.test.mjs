import {test} from "node:test";
import assert from "node:assert/strict";
import {review} from "../deerflow_extension_notebook_preview/static/dist/single.mjs";
import {describe} from "../deerflow_extension_notebook_preview/static/dist/links.mjs";
import {cases} from "./printed-controls.mjs";

const base=cases().find(x=>x.id==="plain").book;
const [M,R]=base.cells;
const m=M.outputs[0].text,r=R.outputs[0].text;
const wrong="[[7 3]\n [2 3]]\n";
const matrix="confusion_matrix(y_test, pred)",report="classification_report(y_test, pred)";
const predict="pred = clf.predict(X_test)\n";
const code=(source,text)=>({...M,source,outputs:[{output_type:"stream",name:"stdout",text}]});
const array=(source,count=2)=>({...M,source,outputs:[{output_type:"execute_result",execution_count:count,
  data:{"text/plain":"array([[8, 2],\n       [1, 4]], dtype=int64)"},metadata:{}}]});
function links(...cells){
  const book={...base,cells:cells.map((c,i)=>({...c,execution_count:i+1,id:"rich-"+i}))};
  return review(book).checked.map(p=>[p.matrixCell,p.reportCell,p.conflict]);
}

test("a model heading matches the saved text and following table",()=>{
  const title="SVM Classification Report:";
  const src="rep = "+report+"\nprint('"+title+"')\nprint(rep)";
  const good=title+"\n"+r;
  const first=code(predict+"cm = "+matrix+"\nprint('Confusion Matrix:')\nprint(cm)","Confusion Matrix:\n"+wrong);
  assert.deepEqual(links(first,code(src,good)),[[1,2,true]]);
  assert.deepEqual(links(first,code(src,good.replace("SVM","KNN"))),[]);
  for(const name of ["Model B Classification Report:","SVM Confusion Matrix:", "SVM Validation Classification Report:"]){
    assert.deepEqual(links(first,code(src.replace(title,name),good.replace(title,name))),[]);
  }
  const both="clf = LogisticRegression()\nclf.fit(X, y)\n"+predict+M.source+"\n"+src;
  assert.deepEqual(links(code(both,m+good)),[]);
});

test("saved binary counts are looked up in the printed matrix and checked one by one",()=>{
  const src="cm = "+matrix+"\nprint(cm)\nfp = cm[0,1]\nfn = cm[1, 0]\n"+
    "print('False positives:', fp)\nprint('False negatives:', fn)\nprint('Correct positives:', cm[1,1])";
  const logs=m+"False positives: 2\nFalse negatives: 1\nCorrect positives: 4\n";
  assert.deepEqual(links(code(src,logs),R),[[1,2,false]]);
  assert.deepEqual(links(R,code(src,logs)),[[2,1,false]]);
  const block={raw:m,matrix:[[8,2],[1,4]],n:2};
  assert.deepEqual(describe(src,[block,...logs.slice(m.length).trimEnd().split("\n")]).writes,["cm","fp","fn"]);
  for(const bad of ["cm[1,0]","cm[0,-1]","cm[0,2]","old[0,1]","cm[ix,1]","cm[0,1].item()","cm[0,1] + 0"]){
    assert.deepEqual(links(code(src.replace("cm[0,1]",bad),logs),R),[],bad);
  }
  for(const dest of ["pred","y_test","cm","fn"]){
    assert.deepEqual(links(code(src.replaceAll("fp",dest),logs),R),[],dest);
  }
  for(const bad of [logs.replace(": 1",": 0"),logs.replace("Correct","Other"),logs+"Training\n"]){
    assert.deepEqual(links(code(src,bad),R),[]);
  }
});

test("a formatted accuracy belongs to the exact assignment and operands",()=>{
  const src=predict+"acc = accuracy_score(y_test, pred)\nprint(f'Accuracy: {acc * 100:.2f}%')\n"+M.source;
  const logs="Accuracy: 80.00%\n"+wrong;
  // A stale-looking scalar must never select the matrix or suppress a conflict.
  assert.deepEqual(links(code(src,logs),R),[[1,2,true]]);
  assert.deepEqual(links(code(src.replace(" * 100:.2f}%",":.2%}"),logs),R),[[1,2,true]]);
  for(const bad of ["Accuracy: 80%", "Accuracy: 80.00","Accuracy: 110.00%", "Score: 80.00%", "Accuracy: 80.000%"]){
    assert.deepEqual(links(code(src,bad+"\n"+m),R),[],bad);
  }
  for(const bad of [src.replace("{acc","{old"),src.replace("{acc","{score()"),src.replace("{acc","{(pred := acc)"),
    src.replace("acc =","pred ="),src.replaceAll("acc ","pred "),src.replace("y_test,","y_val,"),
    src.replace("pred)","other)"),src.replace("print(f","pred = clf.predict(X2)\nprint(f")]){
    assert.deepEqual(links(code(bad,logs),R),[],bad);
  }
  assert.deepEqual(links(M,code(src.replace(M.source,R.source),"Accuracy: 80.00%\n"+r)),[]);
});

test("an exact estimator fit and prediction can precede stdout or a final NumPy result",()=>{
  const init="clf = tree.DecisionTreeClassifier(max_depth=4)\nclf.fit(X, y.ravel())\n"+predict;
  assert.deepEqual(links(code(init+R.source,r),array(matrix)),[[2,1,false]]);
  assert.deepEqual(links(array(init+matrix,1),R),[[1,2,false]]);
  assert.deepEqual(links(array(init+"metrics."+matrix,1),R),[]);
  for(const bad of [init.replace("tree.","custom."),init.replace("tree.","other.tree."),
    init.replace("=4","=callback()"),init.replace("y.ravel()","y.flatten()"),init.replace("ravel()","ravel(f())"),
    init.replace("clf.fit","old.fit"),init.replace("clf.predict","old.predict"),init.replace("pred =","other ="),
    init+predict,init+"pred = a\n"]){
    assert.deepEqual(links(code(bad+R.source,r),array(matrix)),[],bad);
    assert.deepEqual(links(array(bad+matrix,1),R),[],bad);
  }
});

test("rounded AUC requires matching probabilities, estimator, features and truth",()=>{
  const src=predict+"prob = clf.predict_proba(X_test)[:, 1]\n"+
    "print('Accuracy:', round(accuracy_score(y_test, pred), 4))\n"+
    "print('ROC-AUC:', round(roc_auc_score(y_test, prob), 4))\nprint()\n"+R.source;
  const text="Accuracy: 0.8\nROC-AUC: 0.9112\n\n"+r;
  assert.deepEqual(links(code(src,text),M),[[2,1,false]]);
  for(const bad of [src.replace("clf.predict_proba","old.predict_proba"),src.replace("X_test)[","X_val)["),
    src.replace("[:, 1]","[:, feature()]"),src.replace("[:, 1]","[:, 0]"),src.replace("prob =","pred ="),
    src.replace("y_test, prob","y_val, prob"),src.replace("y_test, prob","y_test, old"),
    src.replace("round(","calc("),src.replace("4))","precision()))")]){
    assert.deepEqual(links(code(bad,text),M),[],bad);
  }
  assert.deepEqual(links(code(src,text.replace("0.9112","0.91123")),M),[]);
  assert.deepEqual(links(code(src,text.replace("ROC-AUC","AUC")),M),[]);
});

test("one cell can own both stored tables even beside a competing matrix",()=>{
  const definitions="cm = "+matrix+"\nrep = "+report+"\n";
  const display="print('Confusion Matrix \\n', cm)\nprint('\\nClassification Report\\n', rep)";
  const text="Confusion Matrix \n"+wrong+"\nClassification Report\n"+r;
  assert.deepEqual(links(code(definitions+display,text),M),[[1,1,true]]);
  assert.deepEqual(links(code(definitions.replace("rep =","cm =")+display,text)),[]);
  assert.deepEqual(links(code(definitions+"pred = other\n"+display,text)),[]);
  assert.deepEqual(links(code(definitions+display.replace(", rep",", old"),text)),[]);
  const logs="print('Predicted class:', pred)\nprint('Actual class:', y_test.tolist())\n";
  const vectors="Predicted class: [0 0 ... 1 1]\nActual class: [0, 0, 1, 1, 1]\n";
  assert.deepEqual(links(code(definitions+logs+display,vectors+text)),[[1,1,true]]);
  for(const bad of [logs.replace("pred)","other)"),logs.replace("tolist()","mutate()"),
    logs.replace("y_test.","y_val."),logs.replace("tolist()","tolist(update())")]){
    assert.deepEqual(links(code(definitions+bad+display,vectors+text)),[],bad);
  }
  for(const bad of [vectors.replace("...","... ..."),vectors.replace("...","text"),vectors.replace("1, 1]","...]"),
    vectors.replace("1, 1]", "1, ".repeat(4100)+"1]"),vectors+"unknown run\n"]){
    assert.deepEqual(links(code(definitions+logs+display,bad+text)),[]);
  }
});
