// 实测现有 Vue 页面，而不是直接向数据库造成功结果。只使用独立内存库和临时浏览器档案。
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const puppeteer = require('puppeteer-core')
const { openStore } = require('../../server/store')
const { createApp } = require('../../server/app')

async function main() {
  const executablePath = [process.env.BROWSER_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(p => p && fs.existsSync(p))
  assert.ok(executablePath,'未找到浏览器，可用 BROWSER_PATH 指向 Edge/Chrome')
  assert.ok(fs.existsSync(path.join(__dirname,'../../dist/runtime-config.js')),'先运行 npm run build')
  const store = openStore(':memory:')
  const app = createApp(store)
  let browser
  try {
    await new Promise((ok,no) => { app.once('error',no); app.listen(0,'127.0.0.1',ok) })
    const base = 'http://127.0.0.1:'+app.address().port
    browser = await puppeteer.launch({executablePath,headless:true,pipe:true,args:['--disable-gpu','--no-first-run']})
    const page = await browser.newPage()
    await page.setViewport({width:1440,height:900})
    const errors = []
    page.on('pageerror',e => errors.push(e.message))
    page.on('response',r => { if (r.url().startsWith(base+'/api/') && r.status()>=400) errors.push(r.status()+' '+new URL(r.url()).pathname) })
    const open = async route => page.goto(base+'/#'+route,{waitUntil:'networkidle0'})
    const text = async (selector, value) => page.waitForFunction((s,v) => [...document.querySelectorAll(s)].some(e => e.innerText.includes(v)),{},selector,value)
    await open('/login')
    await page.type('input[type=password]','123456')
    await page.click('.login-btn')
    await page.waitForFunction(() => location.hash.includes('dashboard'))
    assert.equal(await page.evaluate(() => window.ASTRA_DATA_MODE),'sqlite')
    console.log('PASS 浏览器通过 SQLite 服务登录')
    await open('/patients')
    await page.waitForSelector('.toolbar-left .el-button--primary',{visible:true})
    await page.click('.toolbar-left .el-button--primary')
    const dialog = '.el-dialog'
    await page.waitForSelector(dialog+' input[placeholder="请输入患者姓名"]',{visible:true})
    await page.type(dialog+' input[placeholder="请输入患者姓名"]','界面测试甲')
    await page.type(dialog+' input[placeholder="请输入联系电话"]','13900119992')
    const [saved] = await Promise.all([page.waitForResponse(r => r.url()===base+'/api/patients' && r.request().method()==='POST'),page.click(dialog+' .el-dialog__footer .el-button--primary')])
    assert.equal(saved.status(),200)
    assert.equal(store.sql.prepare('SELECT name FROM patients WHERE phone=?').get('13900119992').name,'界面测试甲')
    await page.reload({waitUntil:'networkidle0'})
    await page.type('.search-form input[placeholder="请输入患者姓名"]','界面测试甲')
    await page.click('.search-form .el-button--primary')
    await text('.el-table__body-wrapper tr','界面测试甲')
    assert.equal(await page.evaluate(() => localStorage.getItem('astra_hospital_db_v1')),null)
    console.log('PASS 页面新增档案 → SQL 实表 → 刷新后查询；浏览器无业务快照')
    const diagnosis = store.sql.prepare("SELECT diagnosis FROM visits WHERE id='v13'").get().diagnosis
    for (const [route,label] of [['/outpatient/registrations','REG'],['/outpatient/visits',diagnosis],['/basic/medicines','阿莫西林']]) {
      await open(route); await text('.el-table__body-wrapper',label)
    }
    console.log('PASS 挂号、诊疗、药品页面均返回真实数据')
    await open('/outpatient/exam-applies')
    await page.waitForFunction(() => [...document.querySelectorAll('.el-link')].some(e => e.textContent.trim()==='出具报告'))
    await page.evaluate(() => [...document.querySelectorAll('.el-link')].find(e => e.textContent.trim()==='出具报告').click())
    await page.waitForSelector(dialog+' textarea',{visible:true})
    await page.click(dialog+' .el-select')
    await page.waitForFunction(() => [...document.querySelectorAll('.el-select-dropdown__item:not(.is-disabled)')].some(e=>e.offsetWidth && e.offsetHeight))
    await page.evaluate(() => [...document.querySelectorAll('.el-select-dropdown__item:not(.is-disabled)')].find(e => e.offsetWidth && e.offsetHeight).click())
    await page.type(dialog+' textarea','仅用于界面验证的虚构结果')
    const [report] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/report') && r.request().method()==='POST'),page.click(dialog+' .el-dialog__footer .el-button--primary')])
    assert.equal(report.status(),200)
    const row = store.sql.prepare('SELECT v.code FROM lab_results l JOIN visits v ON l.visitId=v.id WHERE content=?').get('仅用于界面验证的虚构结果')
    assert.ok(row)
    await open('/outpatient/reports')
    await text('.el-table__body-wrapper',row.code)
    const total = store.sql.prepare('SELECT count(DISTINCT visitId) AS n FROM exam_orders').get().n
    await text('.el-pagination__total',String(total))
    console.log('PASS 页面出具报告 → 关联申请落库 → 报告页可查，总数与 SQL 一致')
    assert.deepEqual(errors,[])
    console.log('PASS 无未处理页面异常或失败的业务 HTTP 请求')
  } finally {
    if (browser) await browser.close()
    if (app.listening) await new Promise(done=>app.close(done))
    store.close()
  }
}
main().catch(e => { console.error(e); process.exitCode=1 })
