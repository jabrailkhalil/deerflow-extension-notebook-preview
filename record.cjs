const {chromium}=require("playwright-core")
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict")
const {pathToFileURL}=require("node:url")
async function main(){
 const browser=await chromium.launch({channel:"chrome",headless:true})
 try{
  const p=await browser.newPage({viewport:{width:1200,height:820},offline:true})
  const errors=[]
  p.on("pageerror",e=>errors.push(e.message))
  await p.goto(pathToFileURL(path.resolve("Notebook-Preview.html")).href)
  await p.waitForFunction(()=>window.ready,undefined,{timeout:7000})
  await p.clock.install({time:new Date('2026-12-31T08:00:00Z')})
  await p.clock.pauseAt(new Date('2026-12-31T08:00:03Z'))
  await p.evaluate(()=>document.querySelector("#play").click())
  fs.mkdirSync('frames',{recursive:true})
  for(let frame=0;frame<168;frame++){
   if(frame)await p.clock.runFor(100)
   if(frame%42===0){
    assert.equal(await p.locator('body').getAttribute('data-step'),String(frame/42))
    const w=await p.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight])
    assert.deepEqual(w,[1200,820])
    assert.equal(await p.locator('.mount:visible img').count(),frame===84?0:1)
   }
   await p.screenshot({path:'frames/'+String(frame).padStart(3,'0')+'.png'})
  }
  assert.deepEqual(errors,[])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
