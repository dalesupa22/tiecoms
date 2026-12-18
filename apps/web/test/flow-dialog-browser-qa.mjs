/** Chrome local contra el arnés sintético. Ejecutar con Vite en 127.0.0.1:5197.
 * PLAYWRIGHT_CORE_PATH puede apuntar a una instalación existente de playwright-core.
 */
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-first-run','--no-default-browser-check']});
try {
 for(const [name,width,height] of [['desktop',1200,800],['mobile',390,844]]) {
  const ctx=await browser.newContext({viewport:{width,height},locale:'es-CO'});
  await ctx.route('**/*',r=>r.request().url().startsWith('http://127.0.0.1:5197/')?r.continue():r.abort());
  const page=await ctx.newPage();
  await page.addInitScript(()=>localStorage.setItem('chaggu.issues.flow','1'));
  await page.goto('http://127.0.0.1:5197/harness.html?to=/asuntos&nightly=1&lang=es',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__client?.getState().status==='ready');
  await page.evaluate(()=>{window.__created=[];window.__client.createIssue=async (conversationId,input)=>{window.__created.push({conversationId,input}); return {id:'i2'};};window.__client.commentIssue=async()=>({});});
  await page.locator('.fc-new-btn').first().waitFor();
  async function open() {await page.evaluate(()=>document.querySelector('.fc-new-btn').click());await page.locator('.new-card').waitFor();}
  await open();
  const sizes=await page.locator('.new-card').evaluate(el=>{const m=el.closest('.modal'),r=m.getBoundingClientRect();return {scrollWidth:m.scrollWidth,clientWidth:m.clientWidth,left:r.left,right:r.right,innerWidth:innerWidth, controls:[...el.querySelectorAll('input,select,textarea,button')].map(x=>{const y=x.getBoundingClientRect();return {right:y.right,left:y.left}})}});
  assert(sizes.scrollWidth<=sizes.clientWidth+1,`${name}: horizontal overflow ${JSON.stringify(sizes)}`);
  assert(sizes.left>=-1&&sizes.right<=width+1,`${name}: modal outside viewport ${JSON.stringify(sizes)}`);
  const modalRect=await page.locator('.modal:has(.new-card)').boundingBox();
  assert(sizes.controls.every(x=>x.left>=modalRect.x-1&&x.right<=modalRect.x+modalRect.width+1),`${name}: control clipped ${JSON.stringify(sizes)}`);
  const unassigned=page.getByRole('button',{name:'Sin asignar',exact:true});assert.equal(await unassigned.getAttribute('aria-pressed'),'true');
  await page.locator('.new-card input').first().fill('Solicitud sin responsable');
  await page.locator('.new-card button[type="submit"]').count().then(async count=>{if(count)await page.locator('.new-card button[type="submit"]').click();else await page.locator('.new-card button.primary').click();});
  await page.waitForFunction(()=>window.__created.length===1);let sent=await page.evaluate(()=>window.__created[0]);assert.deepEqual(sent.input.assigneeIds,[]);
  await page.goto('http://127.0.0.1:5197/harness.html?to=/asuntos&nightly=1&lang=es',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__client?.getState().status==='ready');
  await page.evaluate(()=>{window.__created=[];window.__client.createIssue=async (conversationId,input)=>{window.__created.push({conversationId,input});return {id:'i2'}};window.__client.commentIssue=async()=>({})});
  await page.locator('.fc-new-btn').first().waitFor();await open();
  await page.getByRole('button',{name:'Laura Gómez',exact:true}).click();assert.equal(await unassigned.getAttribute('aria-pressed'),'false');
  await page.locator('.new-card input').first().fill('Solicitud con responsable');await page.locator('.new-card button.primary').click();
  await page.waitForFunction(()=>window.__created.length===1);sent=await page.evaluate(()=>window.__created[0]);assert.deepEqual(sent.input.assigneeIds,['laura']);
  console.log(JSON.stringify({viewport:name,width,modal:sizes.clientWidth,noOverflow:true,unassigned:[],assigned:sent.input.assigneeIds}));await ctx.close();
 }
} finally {await browser.close();}
