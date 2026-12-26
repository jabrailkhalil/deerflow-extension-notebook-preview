// Read untrusted saved output as text. Never evaluate notebook source or MIME data.
import { readClassificationReport } from "./classification.mjs";
import { describe, isMetricHeading, storedTables, metricImportsOnly } from "./links.mjs";

const cap = 8 * 1024 * 1024;
function join(parts, max) {
  if (typeof parts === "string") return parts.length <= max ? parts : null;
  if (!Array.isArray(parts) || parts.length > 32768) return null;
  let result = "";
  for (const part of parts) {
    if (typeof part !== "string" || result.length + part.length > max) return null;
    result += part;
  }
  return result;
}

// Only plain square integer arrays are eligible. Python's repr may wrap a
// single row across many lines. Never fill in a suppressed or partial row.
function matrix(raw) {
  const repr = raw.startsWith("array(");
  if (repr) {
    if (!/\]\](?:, *dtype=u?int(?:8|16|32|64))?\)$/.test(raw)) return;
    raw = raw.slice(6,raw.lastIndexOf("]]")+2);
  }
  if (!raw.startsWith("[[") || !raw.endsWith("]]") || /[^0-9 ,\[\]\t\n]/.test(raw)) return;
  const rows = raw.slice(2,-2).split(repr ? /\]\s*,\s*\[/ : /\]\s+\[/, 41);
  if (rows.length<2 || rows.length>40) return;
  let total=0;
  const data=[];
  for (const row of rows) {
    const values = row.trim().split(repr ? /,/ : /\s+/,41).map(s=>s.trim());
    if (values.length!==rows.length || !values.every(s=>/^(?:0|[1-9]\d{0,7})$/.test(s))) return;
    const counts=values.map(Number);
    const n=sum(counts);
    if (!n || n>99999999) return;
    total+=n;
    data.push(counts);
  }
  return {matrix:data,n:rows.length,total};
}
const sum = a=>a.reduce((s,n)=>s+n,0);
const starts = /^(?:[^\[\]\x00-\x1f]{0,159}[ \t:=])?((?:array\()?\[\[)/;
const header = /^ *precision +recall +f1-score +support *$/;
function readBlock(lines,i,limited) {
  const first=lines[i].trim();
  const match=starts.exec(first);
  if (match) {
    const index=first.indexOf(match[1]);
    let raw=first.slice(index);
    const end=raw.startsWith("array(") ? ")" : "]]";
    for (let j=i;j<Math.min(lines.length,i+1024);j++) {
      if (j>i) {
        if (!lines[j].trim() || starts.test(lines[j].trim())) return;
        raw+="\n"+lines[j].trimEnd();
      }
      if (raw.length>65536) {limited();return;}
      if (!raw.endsWith(end)) continue;
      const parsed=matrix(raw);
      if (parsed) return {...parsed,raw,end:j,prefix:!!index};
      return;
    }
  } else if (header.test(lines[i])) {
    let pos=i+2;
    while (pos<lines.length && lines[pos].trim() && pos-i<=102) pos++;
    const n=pos-i-2;
    if (n<2 || n>100 || pos+1>=lines.length) return;
    const legacy = lines[pos+1].trimStart().startsWith("avg / total ");
    const end=pos+(legacy?1:3);
    if (end>=lines.length) return;
    const raw=lines.slice(i,end+1).join("\n").trim();
    const parsed=readClassificationReport(raw);
    if (parsed?.rows.length===n) return {...parsed,n,raw,end,prefix:false};
  }
}

// Match displayed decimals to intervals. Include both half-way boundaries.
// Counts and decimal products are bounded; use exact integers for the products.
function fits(text,hits,support) {
  const denominator=BigInt(support);
  const x = 2n*BigInt(hits)*10n**BigInt(text.length-2) -
            2n*BigInt(text.replace(".",""))*denominator;
  return x>=-denominator && x<=denominator;
}

// Equal counts need not identify a class. A compatible association must
// assign every report row to a DIFFERENT matrix row, not just some row.
function possible(edges) {
  const owners=Array(edges.length).fill(-1);
  function assign(i,seen){
    for(const j of edges[i]) {
      if (seen.has(j)) continue;
      seen.add(j);
      if (owners[j]<0 || assign(owners[j],seen)) {
        owners[j]=i;
        return true;
      }
    }
    return false;
  }
  return edges.every((_,i)=>assign(i,new Set()));
}

export function compare(m,r) {
  if (!m?.matrix || !r?.rows || m.n!==r.n) return null;
  const support=m.matrix.map(sum);
  const totals=m.matrix.map((_,j)=>sum(m.matrix.map(row=>row[j])));
  const correct=sum(m.matrix.map((row,i)=>row[i]));
  const total=sum(support);
  const accuracyConflict=r.accuracy===null ? null : !fits(r.accuracy,correct,total);
  const key=a=>a.slice().sort((x,y)=>x-y).join(",");
  const supportConflict=key(support)!==key(r.rows.map(x=>x.support));
  let recallConflict=null,metricsConflict=null;
  if(!supportConflict) {
    const recall=[],all=[];
    for(const row of r.rows){
      const picks=[],full=[];
      for(let j=0;j<m.n;j++){
        const tp=m.matrix[j][j];
        if(row.support!==support[j] || !fits(row.recall,tp,support[j]))continue;
        picks.push(j);
        // Undefined precision has no unique value across zero_division settings.
        if((!totals[j] || fits(row.precision,tp,totals[j])) &&
           fits(row.f1,2*tp,totals[j]+support[j])) full.push(j);
      }
      recall.push(picks);
      all.push(full);
    }
    recallConflict=!possible(recall);
    metricsConflict=!possible(all);
  }
  return {matrixCell:m.cell,reportCell:r.cell,correct,total,reportAccuracy:r.accuracy,
      accuracyConflict,supportConflict,recallConflict,metricsConflict,undefinedPrecision:totals.includes(0),
    conflict:!!(accuracyConflict||supportConflict||metricsConflict)};
}

const keyword = new Set(("False None True and as assert async await break class continue " +
  "def del elif else except finally for from global if import in is lambda nonlocal " +
  "not or pass raise return try while with yield").split(" "));
const call=/^print[ \t]*\([ \t]*(confusion_matrix|classification_report)[ \t]*\([ \t]*([A-Za-z_]\w*)[ \t]*,[ \t]*([A-Za-z_]\w*)[ \t]*(?:,[ \t]*digits[ \t]*=[ \t]*([1-6])[ \t]*)?\)[ \t]*\)$/;
function expressions(source) {
  if (source===null || /"""|'''|\\[ \t]*\r?\n|\r(?!\n)|[\p{Cf}\u2028\u2029]/u.test(source)) return [];
  return source.replace(/\r\n/g,"\n").split("\n").map(line=>line.split("#",1)[0].trimEnd()).filter(Boolean)
    .map(line=>{
      const hit=call.exec(line);
      if(!hit || keyword.has(hit[2]) || keyword.has(hit[3]) ||
         (hit[4] && hit[1]!=="classification_report"))return null;
      return {matrix:hit[1]==="confusion_matrix",args:hit[2]+","+hit[3],digits:Number(hit[4])};
    });
}

function collect(cell,index,out,budget,saved){
  const limited=()=>{out.limited=true;};
  const source=join(cell.source,32768);
  const items=cell.outputs;
  if (!Array.isArray(items) || !items.length) {
    if(Array.isArray(items) && !items.length && metricImportsOnly(source))return {records:[]};
    if(expressions(source).some(Boolean))out.missing.push(index);
    return;
  }
  out.hasOutput=true;
  if(items.length>2048){limited();return;}
  let plain=true,raw="",chunks=[],newlines=0,failed=false;
  const found=[],trace=[];
  const expression=Number.isSafeInteger(cell.execution_count) && cell.execution_count>0 &&
    items.length===1 && items[0]?.output_type==="execute_result" &&
    items[0].execution_count===cell.execution_count && Object.keys(items[0].data??{}).length===1;
  function flush() {
    if (!raw) return;
    // A table may straddle stdout records. Locate its first printed
    // character in the original records instead of the combined stream.
    const lines=raw.split("\n",32770);
    const locations=chunks;
    raw="";chunks=[];newlines=0;
    if(lines.length>32768){limited();failed=true;return;}
    let active=0,offset=0;
    const positions=lines.map((s,i)=>{
      const start=offset+s.length-s.trimStart().length;
      while(active+1<locations.length && locations[active+1].offset<=start)active++;
      const part=locations[active];
      offset+=s.length+1;
      return {output:part.output,line:i+1-part.first};
    });
    for(let i=0;i<lines.length-1;i++)lines[i]=lines[i].replace(/\r$/,"");
    for(let i=0;i<lines.length;i++){
      if(!lines[i].trim())continue;
      if(--budget.lines<0){limited();failed=true;return;}
      const parsed=readBlock(lines,i,limited);
      if(!parsed){
        if(trace.length<=64)trace.push(lines[i].trim());
        continue;
      }
      if (--budget.blocks<0){limited();failed=true;return;}
      const block={cell:index,...positions[i],...parsed};
      found.push(block);
      if(trace.length<=64)trace.push(block);
      (block.matrix ? out.matrices : out.reports).push(block);
      i=parsed.end;
    }
  }
  for(const [j,item] of items.entries()){
    if(failed)break;
    const stream=item?.output_type==="stream" && item.name==="stdout";
    if(!stream) {
      plain=false;
      if(item?.output_type==="stream" && item.name==="stderr")continue;
      flush();
      if(item?.output_type==="error"){failed=true;break;}
      if(!["display_data","execute_result"].includes(item?.output_type) ||
         !item.data || !Object.hasOwn(item.data,"text/plain"))continue;
    }
    const value=join(stream ? item.text : item.data["text/plain"],1048576);
    if(value===null || raw.length+value.length>1048576 || (budget.chars-=value.length)<0){
      limited();failed=true;break;
    }
    if(value)chunks.push({offset:raw.length,output:j+1,first:newlines});
    for(let k=0;k<value.length;k++)if(value[k]==="\n")newlines++;
    raw+=value;
    if(!stream)flush();
  }
  if(!failed)flush();
  if(failed || found.length>2)return;
  if((plain || expression) && !found.some(block=>block.prefix)){
    const plan=describe(source,trace,expression,saved);
    if(plan){
      for(const row of plan.records)row.order=cell.execution_count;
      return plan;
    }
  }
  if(!found.length)return;
  const statements=expressions(source);
  const calls=statements.filter(Boolean);
  if(calls.length!==found.length || calls.some((c,i)=>c.matrix!==!!found[i].matrix ||
     (c.digits && c.digits!==found[i].digits)))return;
  const records=found.map((block,i)=>({block,args:calls[i].args,order:cell.execution_count}));
  // Extra statements, warnings or log messages always require reader selection.
  if(records.length===2 && calls[0].args===calls[1].args && calls[0].matrix!==calls[1].matrix &&
     statements.indexOf(calls[1])===statements.indexOf(calls[0])+1) {
    const [m,r]=found[0].matrix ? found : [found[1],found[0]];
    const selected=compare(m,r);
    if(selected)out.suggested.push(selected);
  }
}

export function review(book) {
  if(book?.nbformat!==4 || !Array.isArray(book.cells) || book.cells.length>200)
    throw new TypeError("Expected nbformat 4, up to 200 cells");
  const out={checked:[],suggested:[],matrices:[],reports:[],missing:[],limited:false,hasOutput:false};
  const budget={chars:cap,blocks:100,lines:65536};
  const candidates=[],used=new Map();
  const frequencies=new Map();
  for(const cell of book.cells){
    const n=cell?.execution_count;
    if(cell?.cell_type==="code" && n!=null)frequencies.set(n,(frequencies.get(n)||0)+1);
  }
  function pair(a,b,between=[]){
    if(a.from!==b.from || a.api!==b.api || a.args!==b.args || !!a.block.matrix===!!b.block.matrix)return;
    const operands=a.args.split(",");
    if(between.some(x=>(x.args && x.args!==a.args) || operands.includes(x.write)))return;
    const [m,r]=a.block.matrix ? [a.block,b.block] : [b.block,a.block];
    const run=[a.order,...between.map(x=>x.order),b.order];
    const distance=Math.abs(m.cell-r.cell);
    const valid=n=>n==null || (Number.isSafeInteger(n) && n>0);
    const legacy=distance===1 && run.every(n=>n===null);
    const stale=run.some(n=>!valid(n)) || (distance>0 && !legacy &&
      run.some((n,i)=>n==null || frequencies.get(n)!==1 || n!==a.order+i));
    const [actual,predicted]=a.args.split(",");
    const link={actual,predicted,via:distance===0?"same":distance===1?"adjacent":"bridge",
      skipped:Math.max(0,distance-1),matrixRun:(a.block.matrix ? a.order:b.order)??null,
      reportRun:(a.block.matrix ? b.order:a.order)??null};
    if(a.from)link.producer=a.from;
    candidates.push({m,r,stale,link});
    for(const n of new Set([m.cell,r.cell]))used.set(n,(used.get(n)||0)+1);
  }
  const stored=new Map();
  // Keep the entire small window. A different model can have its own
  // open pair. Repeated candidates for the same table remain ambiguous.
  let recent=[];
  for(const [i,cell] of book.cells.entries()){
    if(!cell || !["code","markdown","raw"].includes(cell.cell_type))throw new TypeError("Invalid cell");
    recent=recent.filter(step=>i+1-step.index<=6);
    if(cell.cell_type==="markdown" && cell.execution_count==null && !cell.outputs?.length &&
       isMetricHeading(join(cell.source,256)))continue;
    if(cell.cell_type==="code" && Array.isArray(cell.outputs) && !cell.outputs.length &&
       Number.isSafeInteger(cell.execution_count) && cell.execution_count>0 && i+2<book.cells.length){
      const triple=book.cells.slice(i,i+3);
      if(triple.every((c,j)=>c?.cell_type==="code" && c.execution_count===cell.execution_count+j &&
        frequencies.get(c.execution_count)===1 && (!j || c.outputs?.length))){
        const calls=storedTables(...triple.map(c=>join(c.source,16384)));
        if(calls){
          const from={cell:i+1,run:cell.execution_count};
          calls.forEach((call,j)=>stored.set(i+j+1,{call,from}));
        }
      }
    }
    const plan=cell.cell_type==="code" && collect(cell,i+1,out,budget,stored.get(i));
    if(out.limited)break;
    if(!plan || plan.records.length===2){
      if(plan)pair(...plan.records);
      recent=[];
      continue;
    }
    if(plan.prepared)recent=[];
    const row=plan.records[0];
    if(row){
      for(const [j,step] of recent.entries()){
        if(step.row)pair(step.row,row,recent.slice(j+1));
      }
    }
    recent.push({index:i+1,row,order:cell.execution_count,args:plan.scoreArgs,write:plan.write});
  }
  // An incomplete scan can hide overlaps and must not emit automatic findings.
  if(out.limited) return {...out,checked:[],suggested:[],matrices:[],reports:[]};
  const languages=[book.metadata?.language_info?.name,book.metadata?.kernelspec?.language].filter(x=>x!=null);
  const python=languages.length>0 && languages.every(lang=>typeof lang==="string" && /^python[23]?$/i.test(lang));
  for(const {m,r,stale,link} of candidates){
    if(used.get(m.cell)>1 || used.get(r.cell)>1) continue;
    const result=compare(m,r);
    if(result){
      if(stale || !python)out.suggested.push(result);
      else out.checked.push({...result,link});
    }
  }
  return out;
}
