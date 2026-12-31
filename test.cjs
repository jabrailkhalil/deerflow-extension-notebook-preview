const {chromium}=require('playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const url=pathToFileURL(path.resolve('Notebook-Preview.html')).href
const files=['loss.ipynb','cleared.ipynb']
const cell=JSON.parse(fs.readFileSync(files[0])).cells[1]
const png=cell.outputs[1].data['image/png']
const img='data:image/png;base64,'+(Array.isArray(png)?png.join(''):png).replace(/\s/g,'')
const screens=[1200,820]
async function test(){
 const browser=await chromium.launch({channel:'chrome',headless:true})
 try{
 const page=await browser.newPage({viewport:{width:1200,height:820},offline:true})
 const err=[]
 page.on('pageerror',e=>{console.error(e);err.push(e.message)})
 page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,180))})
 page.setDefaultTimeout(5500)
 await page.goto(url)
 await page.waitForFunction(()=>window.ready)
 const click=selector=>page.locator(selector).click()
 for (const [w,h] of [[1200,820],[390,850],[320,720],[1024,768]]){
  await page.setViewportSize({width:w,height:h})
  for(const lang of ['zh-CN','en']){
   if(await page.locator('html').getAttribute('lang')!==lang){await click('#lang');await page.waitForFunction(()=>window.ready)}
   for(const i of [0,1,2,3]){
    await click('.steps button:nth-child('+(i+1)+')')
    const nb=page.locator('.mount:visible')
    assert.equal(await nb.locator('section>pre').textContent(),cell.source.join(''))
    assert.equal(await nb.locator('img').count(),i===2?0:1)
    if(i!==2)assert.equal(await nb.locator('img').getAttribute('src'),img)
    assert.equal(await page.locator('#download').getAttribute('download'),files[+(i===2)])
    const box=await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight,document.querySelector('aside').offsetHeight,document.querySelector('.paper').offsetHeight])
    if(w===1200 || w===390)await page.screenshot({path:'sample-'+w+'-'+lang+'-'+i+'.png',fullPage:true})
    console.log(w,lang,i,...box)
    assert.ok(box[0]<=w)
    if(w===1200)assert.equal(box[1],820)
   }
  }
 }
 await click('.tabs button:last-child')
 await page.keyboard.press('ArrowRight')
 assert.equal(await page.locator('#download').getAttribute('download'),files[0])
 await click('.tabs button:last-child')
 const pending=page.waitForEvent('download')
 await click('#download')
 const dl=await pending
 assert.deepEqual(fs.readFileSync(await dl.path()),fs.readFileSync(files[1]))
 await click('#play')
 await page.waitForFunction(()=>document.querySelectorAll('.steps button')[3].getAttribute('aria-current')==='true')
 await click('#play')
 assert.deepEqual(err,[])
 console.log("All checks passed")
 }finally{await browser.close()}
}
test().catch(e=>{console.error(String(e).slice(0,300));process.exitCode=1})
