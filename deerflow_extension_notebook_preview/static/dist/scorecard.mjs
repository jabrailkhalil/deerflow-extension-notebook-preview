// A season heading must be printed literally. The stream reader trims
// margins, but the space before a value printed with end="" is significant.
import {binding, statements, variable} from "./links.mjs";
import {printed} from "./trace.mjs";

const heading=/^print\s*\(\s*(['"])(([A-Za-z0-9 ]{2,24}) for ([1-9]\d{3})(?:-(\d{2}))? Season: ?)\1\s*(?:,\s*end\s*=\s*(['"])\6\s*)?\)$/;
const displayed=line=>/^print\s*\((.*)\)$/.exec(line)?.[1].trim();
const call=/^(sklearn\.metrics\.)?(\w+)\s*\(\s*(\w+)\s*,\s*(\w+)\s*(,\s*pos_label\s*=\s*0\s*)?\)$/;

function season(line,kind,output,values){
  const hit=heading.exec(line);
  if(!hit)return;
  const [,,label,title,year,end,continued]=hit;
  if(title!==kind || !!continued!==!!values || (end && Number(end)!==(Number(year)+1)%100))return;
  if(values){
    if(!values.some(v=>Number.isFinite(v) && output===label+printed(v)))return;
  }else if(output!==label.trimEnd())return;
  return year;
}

function metric(expression,method,negative=false){
  const hit=call.exec(expression);
  if(!hit || hit[2]!==method || !!hit[5]!==negative)return;
  const [,api="",,a,b]=hit;
  if(!variable(a) || !variable(b) || a===b)return;
  return {api,args:a+","+b};
}

export function scorecard(source,trace){
  const block=trace[1];
  if(block?.n!==2 || block.prefix || (trace.length!==2 && trace.length!==7))return;
  const lines=statements(source);
  if(!lines)return;
  if(trace.length===2){
    if(lines.length!==3 || displayed(lines[1])!=="" || block.digits!==2 ||
       !block.accuracy || block.rows?.[0]?.label!=="0" || block.rows[1]?.label!=="1")return;
    const series=season(lines[0],"Classification Report",trace[0]);
    const report=metric(displayed(lines[2]),"classification_report");
    if(series && report)return {records:[{block,series,...report}],writes:[]};
    return;
  }

  if(!block.matrix || !block.raw?.startsWith("[["))return;
  const [[tn,fp],[fn,tp]]=block.matrix;
  if(!(tp+fp) || !(tn+fn))return;
  const p=tp/(tp+fp),r=tp/(tp+fn);
  // sklearn has printed F1 from counts and from the harmonic mean.
  // Accept only the exact float string for one of those expressions.
  const fields=[
    ["Confusion Matrix","confusion_matrix"],
    ["Accuracy","accuracy_score",[(tn+tp)/(tn+fp+fn+tp)]],
    ["Recall","recall_score",[r]],
    ["Specificity","recall_score",[tn/(tn+fp)]],
    ["Precision","precision_score",[p]],
    ["F1","f1_score",[2*tp/(2*tp+fp+fn),2*p*r/(p+r)]]
  ];
  // Each assignment has exactly two prints. Only the matrix gets a
  // separate heading line, with the five remaining values inline.
  if(lines.length!==3*fields.length)return;
  const row={block,api:"sklearn.metrics.",labels:["0","1"]},writes=[];
  for(const [i,[kind,method,values]] of fields.entries()){
    const assign=binding.exec(lines[3*i]);
    const stat=assign && metric(assign[2],method,kind==="Specificity");
    if(!stat || stat.api!==row.api || (row.args && stat.args!==row.args))return;
    row.args=stat.args;
    const dest=assign[1];
    if(!variable(dest) || writes.includes(dest) || row.args.split(",").includes(dest) ||
       displayed(lines[3*i+2])!==dest)return;
    writes.push(dest);
    const year=season(lines[3*i+1],kind,trace[i ? i+1 : 0],values);
    if(!year)return;
    if(!i)row.series=year;
    else if(year!==row.series){
      // Keep one contradictory auxiliary caption visible to the reader.
      // Any second discrepancy makes the scorecard ambiguous.
      if(row.captionConflict)return;
      Object.assign(row,{captionConflict:true,captionMetric:kind,captionYear:year});
    }
  }
  return {records:[row],writes,write:writes[0],scoreArgs:row.args};
}
