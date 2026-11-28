const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const { openStore } = require('../../server/store')
const { createApp } = require('../../server/app')

// 每例独立库、独立端口；不连接、更不重置学生的实际作业库。
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hospital-course-'))
  const file = path.join(dir,'test.sqlite')
  let app, store, base
  const stop = async () => {
    if (app) { await new Promise(resolve => { app.close(resolve); app.closeIdleConnections() }); app = null }
    if (store) { store.close(); store = null }
  }
  const start = async () => {
    store = openStore(file)
    app = createApp(store)
    await new Promise((resolve,reject) => { app.once('error',reject); app.listen(0,'127.0.0.1',resolve) })
    base = 'http://127.0.0.1:'+app.address().port
  }
  t.after(async () => { await stop(); if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(dir) })
  await start()
  const call = async (method,url,token,body) => {
    const res = await fetch(base+'/api'+url,{ method, headers:{ ...(token ? {'X-Token':token} : {}), 'Content-Type':'application/json' },
      body:body ? JSON.stringify(body) : undefined })
    return { status:res.status, body:await res.json() }
  }
  const login = async (account='admin') => {
    const res = await call('POST','/auth/login',null,{account,password:'123456'})
    assert.equal(res.status,200,JSON.stringify(res.body))
    return res.body.data.token
  }
  const ok = async (...args) => {
    const res = await call(...args)
    assert.equal(res.status,200,JSON.stringify(res.body))
    return res.body.data ?? res.body
  }
  return { call,ok,login, get sql(){return store.sql}, get url(){return base}, async restart(){await stop(); await start()} }
}
const patient = { name:'课程测试甲',gender:'女',phone:'13900119991',birthDate:'2000-01-01',allergy:'演示记录' }
const slot = { doctorId:'s1',departmentId:'dep1',date:'2026-08-28',period:'上午' }
const count = (sql,table) => sql.prepare('SELECT count(*) AS n FROM '+table).get().n

test('真实库初始化：种子外键、约束、脱敏统计及四条示例查询', async t => {
  const f = await fixture(t)
  assert.equal(f.sql.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  assert.deepEqual(f.sql.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(count(f.sql,'patients'),12)
  assert.equal(count(f.sql,'registrations'),21)
  assert.equal(count(f.sql,'visits'),13)
  assert.equal(count(f.sql,'lab_results'),8)
  assert.equal(count(f.sql,'medicines'),10)
  assert.equal(count(f.sql,'v_booking'),count(f.sql,'registrations'))
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM app_state WHERE name IN ('patients','registrations','visits','medicines','lab_results')").get().n,0)
  const hash = f.sql.prepare("SELECT passwordHash FROM staff WHERE id='s0'").get().passwordHash
  assert.match(hash,/^scrypt:/)
  assert.throws(() => f.sql.prepare("UPDATE medicines SET stock=-1 WHERE id='m1'").run(),/constraint/i)
  assert.throws(() => f.sql.prepare("INSERT INTO lab_results VALUES ('v1','e3','测试','2026-08-28')").run(),/FOREIGN KEY/)
  assert.throws(() => f.sql.prepare("DELETE FROM patients WHERE id='p1'").run(),/FOREIGN KEY/)
  const queries = fs.readFileSync(path.join(__dirname,'../../database/queries.sql'),'utf8').split(/^-- name: [^\n]*\n/m).slice(1)
  assert.equal(queries.length,4)
  for (const q of queries) {
    const rows = f.sql.prepare(q).all()
    assert.ok(rows.length)
    assert.ok(!Object.keys(rows[0]).some(k => ['phone','history','content','patientName'].includes(k)))
  }
})

test('会话隔离、角色权限、账号信息保护与独立前端模式开关', async t => {
  const f = await fixture(t)
  assert.match(await (await fetch(f.url+'/runtime-config.js')).text(),/sqlite/)
  assert.equal((await f.call('GET','/patients')).status,401)
  const admin = await f.login(), cashier = await f.login('13800001000')
  assert.notEqual(cashier,admin)
  assert.equal((await f.ok('GET','/auth/profile',cashier)).role,'挂号收费员')
  assert.equal((await f.call('GET','/audit-events',cashier)).status,403)
  assert.equal((await f.call('PUT','/ai/settings',cashier,{enabled:false})).status,403)
  const staff = await f.ok('GET','/staff',admin)
  assert.ok(staff.list.length && !JSON.stringify(staff).includes('password'))
  await f.ok('POST','/auth/logout',cashier)
  assert.equal((await f.call('GET','/auth/profile',cashier)).status,401)
  assert.equal((await f.ok('GET','/auth/profile',admin)).id,'s0')
})

test('五项临床业务：建档→按排班预约→诊疗/处方/医技→收费、发药、报告→重启复查', async t => {
  const f = await fixture(t)
  let token = await f.login()
  const p = await f.ok('POST','/patients',token,patient)
  await f.ok('PUT','/patients/'+p.id,token,{ allergy:'虚构过敏史（更新）' })
  assert.equal((await f.ok('GET','/patients?code='+p.code,token)).total,1)
  const r = await f.ok('POST','/registrations',token,{ ...slot,patientId:p.id })
  const v = await f.ok('POST','/visits',token,{ regId:r.id,visitStatus:'已完成',complaint:'模拟就诊',diagnosis:'课堂样例',
    prescriptions:[{ medicineId:'m5',qty:2 }], exams:[{ examItemId:'e1',qty:1 }] })
  assert.equal((await f.call('POST','/visits',token,{regId:r.id})).status,422)
  assert.equal((await f.call('PUT','/registrations/'+r.id+'/refund',token)).status,422)
  const originalStock = f.sql.prepare("SELECT stock FROM medicines WHERE id='m5'").get().stock
  const paid = await f.ok('PUT','/visits/'+v.id+'/charge',token)
  assert.equal(paid.totalCents,3800)
  await f.ok('PUT','/visits/'+v.id+'/dispense',token)
  assert.equal(f.sql.prepare("SELECT stock FROM medicines WHERE id='m5'").get().stock,originalStock-2)
  await f.ok('POST','/visits/'+v.id+'/report',token,{ examItemId:'e1',content:'虚构检验结果，用于课程测试' })
  assert.equal((await f.call('POST','/visits/'+v.id+'/report',token,{examItemId:'e1',content:'重复记录'})).status,422)
  const cross = f.sql.prepare('SELECT r.patientId,l.content,p.qty FROM lab_results l JOIN visits v ON v.id=l.visitId JOIN registrations r ON r.id=v.regId JOIN prescription_lines p ON p.visitId=v.id WHERE v.id=?').get(v.id)
  assert.equal(cross.patientId,p.id); assert.equal(cross.qty,2); assert.match(cross.content,/虚构检验/)
  assert.equal(f.sql.prepare('SELECT amountCents FROM fee_records WHERE visitId=?').get(v.id).amountCents,3800)
  assert.equal((await f.call('DELETE','/patients/'+p.id,token)).status,422)
  await f.restart()
  assert.equal((await f.call('GET','/auth/profile',token)).status,401)
  token = await f.login()
  const found = (await f.ok('GET','/visits?code='+v.code,token)).list[0]
  assert.equal(found.patientName,patient.name); assert.equal(found.prescriptions[0].amountCents,1300)
  assert.equal(found.reportStatus,'已出报告'); assert.equal(found.reports[0].content,cross.content)
  assert.deepEqual(f.sql.prepare('PRAGMA foreign_key_check').all(),[])
})

test('最后一个号源只分配一次；退号释放额度、退号不可接诊', async t => {
  const f = await fixture(t), token = await f.login()
  const one = { ...slot,date:'2026-12-01',limit:1 }
  await f.ok('POST','/schedules',token,one)
  const claim = patientId => f.call('POST','/registrations',token,{...one,patientId})
  const results = await Promise.all([claim('p1'),claim('p2')])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,422])
  const r = results.find(r=>r.status===200).body.data
  await f.ok('PUT','/registrations/'+r.id+'/refund',token)
  assert.equal((await f.call('POST','/visits',token,{regId:r.id})).status,422)
  assert.equal((await claim('p3')).status,200)
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM v_booking WHERE date=? AND regStatus<>?').get(one.date,'已退号').n,1)
})

test('写入中断同时回滚挂号、流水、计数器与审计；跨科室和无档案预约被拒绝', async t => {
  const f = await fixture(t), token = await f.login()
  const snapshot = () => JSON.stringify([count(f.sql,'registrations'),count(f.sql,'fee_records'),f.sql.prepare("SELECT name,value FROM app_state WHERE name IN ('counters','logs','auditEvents') ORDER BY name").all()])
  const before = snapshot()
  f.sql.exec("CREATE TEMP TRIGGER abort_test BEFORE INSERT ON fee_records BEGIN SELECT RAISE(ABORT,'test-only'); END")
  assert.equal((await f.call('POST','/registrations',token,{ ...slot,patientId:'p1' })).status,409)
  assert.equal(snapshot(),before)
  assert.equal((await f.call('POST','/registrations',token,{ ...slot,patientId:'none' })).status,422)
  assert.equal((await f.call('POST','/registrations',token,{ ...slot,patientId:'p1',departmentId:'dep2' })).status,422)
  assert.equal(snapshot(),before)
})

test('同药多行按总量检查库存；已有报告不能被改为孤立结果', async t => {
  const f = await fixture(t), token = await f.login()
  const r = await f.ok('POST','/registrations',token,{ ...slot,patientId:'p1' })
  const v = await f.ok('POST','/visits',token,{regId:r.id, prescriptions:[{medicineId:'m5',qty:150},{medicineId:'m5',qty:100}], exams:[{examItemId:'e1',qty:1}]})
  await f.ok('POST','/visits/'+v.id+'/report',token,{examItemId:'e1',content:'模拟结果'})
  assert.equal((await f.call('PUT','/visits/'+v.id,token,{exams:[]})).status,422)
  await f.ok('PUT','/visits/'+v.id+'/charge',token)
  assert.equal((await f.call('PUT','/visits/'+v.id+'/dispense',token)).status,422)
  assert.equal(f.sql.prepare("SELECT stock FROM medicines WHERE id='m5'").get().stock,200)
  assert.equal(f.sql.prepare('SELECT dispenseStatus FROM visits WHERE id=?').get(v.id).dispenseStatus,'未发药')
})

test('住院占床/取消、原 AI 开关和审计在课程模式可用；重置只改测试库', async t => {
  const f = await fixture(t), token = await f.login()
  const a = await f.ok('POST','/admissions',token,{patientId:'p0',departmentId:'dep1',wardId:'w1',bedId:'b1',doctorId:'s10',depositCents:0})
  assert.equal(f.sql.prepare("SELECT status FROM beds WHERE id='b1'").get().status,'占用')
  await f.ok('PUT','/admissions/'+a.id+'/cancel',token)
  assert.equal(f.sql.prepare("SELECT status FROM beds WHERE id='b1'").get().status,'空闲')
  await f.ok('PUT','/ai/settings',token,{enabled:false})
  assert.equal((await f.ok('GET','/ai/settings',token)).enabled,false)
  await f.ok('PUT','/ai/settings',token,{enabled:true})
  assert.ok((await f.ok('GET','/audit-events',token)).total>0)
  await f.ok('POST','/system/reset',token)
  assert.equal(count(f.sql,'admissions'),4)
  assert.deepEqual(f.sql.prepare('PRAGMA foreign_key_check').all(),[])
})

test('不覆盖其他项目的同名 SQLite 文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hospital-foreign-'))
  const file = path.join(dir,'unrelated.sqlite')
  try {
    const db = new DatabaseSync(file); db.exec('CREATE TABLE unrelated(note TEXT)'); db.close()
    const before = fs.readFileSync(file)
    assert.throws(() => openStore(file),/不.*支持/)
    assert.deepEqual(fs.readFileSync(file),before)
  } finally { fs.unlinkSync(file); fs.rmdirSync(dir) }
})
