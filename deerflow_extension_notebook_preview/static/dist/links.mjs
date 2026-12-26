// A deliberately small grammar for saved Python cells. Bind calls to output
// positions, never to the values of the metrics. Do not execute input code.
const keywords = new Set(("False None True and as assert async await break class continue " +
  "def del elif else except finally for from global if import in is lambda nonlocal " +
  "not or pass raise return try while with yield print metrics skmetrics sklearn confusion_matrix classification_report " +
  "accuracy_score recall_score precision_score f1_score roc_auc_score").split(" "));
const variable = s=>/^[A-Za-z_]\w{0,99}$/.test(s) && !keywords.has(s);
const score = /^(?:accuracy|precision|recall|f1)_score\(\s*(\w+)\s*,\s*(\w+)\s*\)$/;
const scalar = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const metric = /^(?:(?:metrics|skmetrics|sklearn\.metrics)\.)?(confusion_matrix|classification_report)\s*\(\s*(\w+)\s*,\s*(\w+)\s*([,\s][\s\S]*|)\)$/;
const imported=/^from\s+sklearn\.metrics\s+import\s+(.+)$/;
const display=/^print\s*\(\s*(.*?)\s*\)$/;
const binding=/^([A-Za-z_]\w*)\s*=\s*(.+)$/;

// Only complete, top-level statements. Join continuations inside an open
// call, but reject magic, suites, hidden controls and multiline strings.
function statements(source) {
  if(!source || source.length>16384 || /[^\S \r\n\t]/.test(source) || /[\p{Cf}\u2028\u2029;\x00-\x08\x0b\x0c\x0e-\x1f]|\r(?!\n)|"""|'''|\\\s*\n/u.test(source))return;
  const lines=[];
  let current="",depth=0;
  for(const raw of source.split(/\r?\n/)){
    const line=raw.split("#",1)[0].trimEnd();
    if(!line)continue;
    if(!depth && /^\s/.test(line))return;
    let quote="";
    for(const c of line){
      if(quote){if(quote===c)quote="";continue;}
      if(c==="'" || c==='"')quote=c;
      if(c==="(")depth++;
      if(c===")")depth--;
      if(depth<0 || depth>4)return;
    }
    if(quote)return;
    current+=(current?" ":"")+line.trim();
    if(current.length>1536 || lines.length>=48)return;
    if(!depth){lines.push(current);current="";}
  }
  if(!depth)return lines;
}
function tableCall(s) {
  const match=metric.exec(s);
  if(!match)return;
  const [,kind,a,b,rest]=match;
  if(!variable(a) || !variable(b) || a===b)return;
  const matrix=kind==="confusion_matrix";
  const item={matrix,args:a+","+b,api:s.slice(0,s.indexOf(kind))};
  let tail=rest.trim();
  if (tail && tail!==",") {
    if(matrix || !tail.startsWith(","))return;
    tail=tail.slice(1).trim().replace(/,\s*$/,"");
    // Literal labels or plain names change presentation only. Never accept
    // labels=, sample_weight=, **options, slicing, calls or normalisation.
    const options=tail.split(/,\s*(?=(?:target_names|digits|zero_division)\s*=)/);
    const used=new Set();
    for(const opt of options){
      const option=/^(\w+)\s*=\s*(.+)$/.exec(opt.trim());
      if(!option || used.has(option[1]))return;
      const [,key,value]=option;
      used.add(key);
      if(key==="digits" && /^[1-6]$/.test(value))item.digits=Number(value);
      else if(key==="target_names"){
        if(/^\[.*\]$/.test(value)){
          const labels=value.slice(1,-1).trim().replace(/,\s*$/,"").split(",").map(s=>s.trim());
          if(!labels.every(s=>/^(['"])[^'"\\]{1,96}\1$/.test(s)))return;
          item.names=labels.map(s=>s.slice(1,-1));
        }else if(!variable(value) && !(value.endsWith(".classes_") && variable(value.slice(0,-9))))return;
      }else if(key!=="zero_division" || !/^[01]$/.test(value))return;
    }
  }
  return item;
}

function heading(s){
  const key=s.trim().replace(/[: ]+$/,"").trim().toLowerCase();
  if(key==="confusion matrix" || key==="classification report")return key;
}
function literal(s){
  const m=/^(['"])([^'"]*)\1$/.exec(s);
  if(m && !/\\(?!n)/.test(m[2]))return m[2].replace(/\\n/g,"\n").trim();
}

function metricImport(line){
  const from=imported.exec(line);
  if(!from)return false;
  const src=from[1], wrapped=src.startsWith("(") && src.endsWith(")");
  const names=(wrapped ? src.slice(1,-1).trim().replace(/,$/,"") : src).split(",");
  return names.every(s=>/^(?:confusion_matrix|classification_report|accuracy_score|precision_score|recall_score|f1_score|roc_auc_score)$/.test(s.trim()));
}
function matches(call,block){
  return block && typeof block!=="string" && !!block.matrix===call.matrix &&
    (!call.digits || call.digits===block.digits) &&
    (!call.names || (call.names.length===block.n && call.names.every((name,i)=>name===block.rows[i].label)));
}

// Support an explicit two-result producer followed by two plain consumers.
// No global name lookup: a stored result never crosses unrelated statements.
export function storedTables(producer,first,second){
  const lines=statements(producer);
  if(!lines)return;
  while(lines.length && metricImport(lines[0]))lines.shift();
  if(lines.length!==2)return;
  const vars=new Map();
  for(const line of lines){
    const a=binding.exec(line);
    if(!a || !variable(a[1]) || vars.has(a[1]))return;
    const call=tableCall(a[2]);
    if(!call)return;
    vars.set(a[1],call);
  }
  const [a,b]=vars.values();
  if(a.matrix===b.matrix || a.api!==b.api || a.args!==b.args || a.args.split(",").some(key=>vars.has(key)))return;
  const result=[];
  for(const s of [first,second]){
    const body=statements(s);
    if(body?.length!==1)return;
    const name=display.exec(body[0])?.[1];
    if(!vars.has(name))return;
    result.push(vars.get(name));vars.delete(name);
  }
  return result;
}

// Common estimator construction is allowed only before the first output.
// No user-defined functions, callbacks, unpacking or nested arguments.
function estimator(rhs){
  const m=/^(?:SVC|LinearSVC|LogisticRegression|KNeighborsClassifier|DecisionTreeClassifier|RandomForestClassifier|GaussianNB|MultinomialNB|GradientBoostingClassifier|AdaBoostClassifier|XGBClassifier)\(([^()]*)\)$/.exec(rhs);
  if(!m)return false;
  if(!m[1].trim())return true;
  const seen=new Set();
  for(const field of m[1].trim().replace(/,$/,"").split(",")){
    const opt=/^([A-Za-z_]\w*)\s*=\s*(True|False|None|-?\d+(?:\.\d+)?|'[\w.-]+'|"[\w.-]+")$/.exec(field.trim());
    if(!opt || !variable(opt[1]) || seen.has(opt[1]))return false;
    seen.add(opt[1]);
  }
  return true;
}

// A trace contains exact table locations and individual non-table lines.
// Distinguish an unexplained log from a label or score printed by the code.
export function describe(source,trace,expression=false,saved) {
  if(saved){
    if(!expression && trace.length===1 && matches(saved.call,trace[0]) && !trace[0].raw.startsWith("array("))
      return {records:[{block:trace[0],args:saved.call.args,from:saved.from}]};
    return;
  }
  const lines=statements(source);
  if(!lines?.length || trace.length>64)return;
  let index=0,prepared=false,pending,scoreArgs,logs=0;
  const records=[];
  const printed=s=>{
    if(!s)return true;
    const label=heading(s);
    return label && typeof trace[index]==="string" && heading(trace[index++])===label;
  };
  function acceptScore(args, prefix=""){
    const value=trace[index++];
    if(typeof value!=="string" || (prefix && !value.startsWith(prefix+" ")) ||
       !scalar.test(value.slice(prefix.length).trim()) || (args && scoreArgs && args!==scoreArgs))return false;
    logs++;
    if(args)scoreArgs=args;
    return true;
  }
  if(expression){
    // Jupyter displays only the last expression. A local assignment must
    // be followed immediately by the same name, never a second expression.
    while(lines.length && metricImport(lines[0]))lines.shift();
    if(trace.length!==1 || !lines.length || lines.length>2)return;
    const dest=lines.length===2 ? binding.exec(lines[0]) : null;
    if(lines.length===2 && (!dest || !variable(dest[1]) || lines[1]!==dest[1]))return;
    const call=tableCall(dest ? dest[2] : lines[0]),block=trace[0];
    if(call?.matrix && matches(call,block) && block.raw.startsWith("array(")){
      if(dest && call.args.split(",").includes(dest[1]))return;
      return {records:[{block,args:call.args,api:call.api}],write:dest?.[1]};
    }
    if(lines.length!==1 || !score.test(lines[0]))return;
  }
  let write;
  const models=new Set();
  for(const line of lines){
    if(metricImport(line))continue;
    const fit=/^(\w+)\.fit\(\s*(\w+)\s*,\s*(\w+)\s*\)$/.exec(line);
    if(fit && !pending && !records.length && !logs && models.has(fit[1]) &&
        variable(fit[2]) && variable(fit[3]))continue;
    const assign=binding.exec(line);
    if(assign && !pending){
      const [,dest,rhs]=assign,call=tableCall(rhs);
      if(call && !call.args.split(",").includes(dest) && variable(dest)){
        write=dest;pending={dest,call};continue;
      }
      // A prediction prepared before BOTH tables can start a new chain,
      // but can never continue the preceding one.
      if(!records.length && !logs && variable(dest) && estimator(rhs)){
        models.add(dest);prepared=true;continue;
      }
      const predict=/^(\w+)\.predict\(\s*(\w+)\s*\)$/.exec(rhs);
      if(!records.length && !logs && variable(dest) &&
          ((predict && variable(predict[1]) && variable(predict[2])) ||
           (rhs.endsWith(".best_estimator_") && variable(rhs.slice(0,-16))))){
        prepared=true;continue;
      }
      return;
    }
    const print=display.exec(line);
    if(!print){
      const stat=score.exec(line);
      if(!expression || lines.length!==1 || !stat || !acceptScore(stat[1]+","+stat[2]))return;
      continue;
    }
    let body=print[1],prefix="";
    const text=literal(body);
    if(text!==undefined || !body){
      if(!printed(text))return;
      continue;
    }
    const first=/^((['"])[^'"]*\2)\s*,\s*(.+)$/.exec(body);
    if(first){
      prefix=literal(first[1]);
      if(prefix===undefined)return;
      body=first[3];
    }
    const stat=score.exec(body);
    if(stat || /^(?:score|accuracy|recall|precision|f1)$/i.test(body)){
      if(prefix && !/^(?:accuracy(?:[ _]score)?|score|precision|recall|f1)\s*:?$/i.test(prefix))return;
      if(!acceptScore(stat ? stat[1]+","+stat[2] : null,prefix))return;
      continue;
    }
    const call=pending && body===pending.dest ? pending.call : tableCall(body);
    if(!call || (pending && body!==pending.dest) || !printed(prefix))return;
    const block=trace[index++];
    if(!matches(call,block) || (block.matrix && block.raw.startsWith("array(")))return;
    pending=null;
    records.push({block,args:call.args,api:call.api});
  }
  if(pending || index!==trace.length || records.length>2 ||
     records.some(r=>scoreArgs && scoreArgs!==r.args))return;
  if(!records.length && (prepared || logs!==1))return;
  return {records,prepared,scoreArgs,write};
}

export function metricImportsOnly(text){
  const lines=statements(text);
  return !!lines?.length && lines.every(metricImport);
}

// Only cross an ordinary metric heading. Free prose may announce another
// test split, dataset or model, even though Markdown itself does not run.
export function isMetricHeading(text){
  return typeof text==="string" && text.length<=256 &&
    /^(?:#{1,6}\s*)?(?:\d{1,3}[.)]\s+)?(?:classification (?:metrics|report)|confusion matrix|metrics|evaluation|results|model evaluation|classification results|calculating accuracy metrics)?[ :]*$/i.test(text.trim());
}
