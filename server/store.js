// SQLite 是课程模式唯一的业务数据源。表按外键拓扑排序，只有发生变化的行才会写回。
// 原业务函数保持同步：一次请求读取同一快照，规则、流水、日志及审计在同一事务提交。
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const domain = require('../src/mock/db')
const { buildSeed } = require('../src/mock/seed')
const { withPreferences } = require('../src/ai/config')

const TABLES = {
  departments: 'departments', staff: 'staff', patients: 'patients', medicines: 'medicines',
  exam_items: 'examItems', schedules: 'schedules', registrations: 'registrations', visits: 'visits',
  prescription_lines: null, exam_orders: null, lab_results: null, stocks: 'stocks',
  fee_items: 'feeItems', wards: 'wards', beds: 'beds', admissions: 'admissions',
  inpatient_orders: 'orders', settlements: 'settlements', fee_records: 'feeRecords', app_state: null
}
const AUX = ['version','demoToday','savedAt','counters','logs','roles','menus','auditEvents','todos','reminderAcks','aiEvents','aiPreferences']
const ORDER_REF = { '药品': 'medicineId', '医技项目': 'examItemId', '收费项目': 'feeItemId' }
const FEE_REF = { '挂号费': 'regId', '门诊收费': 'visitId', '住院结算补缴': 'admissionId', '住院结算退费': 'admissionId' }
const APP_ID = 1213221937
const schema = fs.readFileSync(path.join(__dirname, '../database/schema.sql'), 'utf8')
const defaultFile = path.join(__dirname, '../var/hospital.sqlite')
const quote = name => '"' + name + '"' // 仅用于本地固定表和 schema 列，不来自请求。
const slot = s => JSON.stringify([s.doctorId, s.departmentId, s.date, s.period])

function hashPassword(value) {
  const salt = randomBytes(16).toString('hex')
  return 'scrypt:' + salt + ':' + scryptSync(value, salt, 32).toString('hex')
}
function checkPassword(input, hash) {
  if (typeof input !== 'string' || input.length > 256 || !/^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/.test(hash)) return false
  const [,salt,key] = hash.split(':')
  return timingSafeEqual(scryptSync(input, salt, 32), Buffer.from(key, 'hex'))
}

function flatten(s) {
  const rows = {}
  for (const [table, key] of Object.entries(TABLES)) rows[table] = key ? s[key] : []
  rows.staff = s.staff.map(({ password, ...r }) => ({
    ...r, departmentId: r.departmentId || null, enabled: Number(r.enabled),
    passwordHash: password.startsWith('scrypt:') ? password : hashPassword(password)
  }))
  const slots = new Map(s.schedules.map(sc => [slot(sc), sc.id]))
  rows.registrations = s.registrations.map(r => {
    const scheduleId = slots.get(slot(r))
    if (!scheduleId) throw new Error('挂号记录必须关联原科室、医生、日期与时段的排班')
    return { ...r, scheduleId }
  })
  for (const v of s.visits) {
    v.prescriptions.forEach((l,i) => rows.prescription_lines.push({ ...l, visitId: v.id, lineNo: i+1 }))
    v.exams.forEach((l,i) => rows.exam_orders.push({ ...l, visitId: v.id, lineNo: i+1 }))
    v.reports.forEach(l => rows.lab_results.push({ ...l, visitId: v.id }))
  }
  rows.admissions = s.admissions.map(a => ({ ...a, doctorId: a.doctorId || null }))
  rows.inpatient_orders = s.orders.map(o => ({ ...o, [ORDER_REF[o.type]]: o.refId }))
  rows.fee_records = s.feeRecords.map(f => ({ ...f, [FEE_REF[f.type]]: f.refId }))
  rows.app_state = AUX.filter(name => s[name] !== undefined).map(name => ({ name, value: JSON.stringify(s[name]) }))
  return rows
}

function inflate(rows, bookingRows) {
  const s = Object.fromEntries(rows.app_state.map(({name,value}) => [name, JSON.parse(value)]))
  for (const [table, key] of Object.entries(TABLES)) {
    if (key) s[key] = rows[table].map(row => ({ ...row }))
  }
  s.staff = rows.staff.map(({ passwordHash, ...r }) => ({ ...r, password: passwordHash, enabled: !!r.enabled, departmentId: r.departmentId || '' }))
  s.admissions.forEach(a => { a.doctorId = a.doctorId || '' })
  s.registrations = bookingRows.map(({ scheduleId, ...r }) => r)
  const bookings = new Map(s.registrations.map(r => [r.id,r]))
  const visits = new Map(s.visits.map(v => {
    const { patientId, doctorId, departmentId, date } = bookings.get(v.regId)
    Object.assign(v, { patientId, doctorId, departmentId, date, prescriptions: [], exams: [], reports: [] })
    return [v.id,v]
  }))
  for (const [table, key] of [['prescription_lines','prescriptions'],['exam_orders','exams']]) {
    for (const { visitId, lineNo, ...line } of rows[table].slice().sort((a,b) => a.lineNo-b.lineNo)) visits.get(visitId)[key].push(line)
  }
  for (const {visitId,...report} of rows.lab_results) {
    const v = visits.get(visitId)
    v.reports.push({ ...report, examItemName: v.exams.find(e => e.examItemId === report.examItemId).examItemName })
  }
  s.orders = rows.inpatient_orders.map(({medicineId,examItemId,feeItemId,...o}) => ({ ...o, refId: medicineId || examItemId || feeItemId }))
  s.feeRecords = rows.fee_records.map(({regId,visitId,admissionId,...f}) => ({ ...f, refId: regId || visitId || admissionId }))
  return s
}

function compileTables(sql) {
  return Object.keys(TABLES).map(name => {
    const info = sql.prepare('PRAGMA table_info(' + quote(name) + ')').all() // 排除生成列
    const columns = info.map(i => i.name)
    const keys = info.filter(i => i.pk).sort((a,b) => a.pk-b.pk).map(i => i.name)
    const other = columns.filter(c => !keys.includes(c))
    const where = keys.map(c => quote(c)+'=?').join(' AND ')
    const key = row => JSON.stringify(keys.map(c => row[c]))
    const put = sql.prepare('INSERT INTO '+quote(name)+' ('+columns.map(quote).join(',')+') VALUES ('+columns.map(() => '?').join(',')+')')
    const edit = sql.prepare('UPDATE '+quote(name)+' SET '+other.map(c => quote(c)+'=?').join(',')+' WHERE '+where)
    const del = sql.prepare('DELETE FROM '+quote(name)+' WHERE '+where)
    return { name, key, keys, columns, other, put, edit, del, read: sql.prepare('SELECT * FROM '+quote(name)+' ORDER BY rowid') }
  })
}

function writeChanges(tables, before, after) {
  const changes = tables.map(t => {
    const old = new Map((before[t.name] || []).map(r => [t.key(r),r]))
    const fresh = new Map(after[t.name].map(r => [t.key(r),r]))
    if (fresh.size !== after[t.name].length) throw new Error('同一业务记录出现重复主键：'+t.name)
    return { t, old, fresh }
  })
  for (const {t,old,fresh} of [...changes].reverse()) {
    for (const [k,r] of old) if (!fresh.has(k)) t.del.run(...t.keys.map(c => r[c]))
  }
  for (const {t,old,fresh} of changes) {
    for (const [k,r] of fresh) {
      const prev = old.get(k)
      if (!prev) t.put.run(...t.columns.map(c => r[c] ?? null))
      else if (t.other.some(c => (r[c] ?? null) !== prev[c])) {
        t.edit.run(...[...t.other,...t.keys].map(c => r[c] ?? null))
      }
    }
  }
}

function openStore(filename = defaultFile) {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true })
  const sql = new DatabaseSync(filename)
  let tables, bookings
  try {
    sql.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; BEGIN IMMEDIATE')
    const empty = !sql.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()
    if (empty && !sql.prepare('PRAGMA user_version').get().user_version && !sql.prepare('PRAGMA application_id').get().application_id) {
      sql.exec(schema + '; PRAGMA application_id='+APP_ID)
    }
    if (sql.prepare('PRAGMA application_id').get().application_id !== APP_ID || sql.prepare('PRAGMA user_version').get().user_version !== 1) {
      throw new Error('不是本项目支持的 v1 SQLite 库；未覆盖原文件')
    }
    tables = compileTables(sql)
    bookings = sql.prepare('SELECT * FROM v_booking')
    if (empty) writeChanges(tables, {}, flatten(buildSeed()))
    sql.exec('COMMIT')
  } catch (e) { sql.close(); throw e }
  return {
    sql,
    close: () => sql.close(),
    run(write, fn) {
      sql.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
      try {
        const before = Object.fromEntries(tables.map(t => [t.name,t.read.all()]))
        const snapshot = inflate(before, bookings.all())
        const prefs = { value: snapshot.aiPreferences || {} }
        const { result, state } = withPreferences(prefs, () => domain.withTransactionState(snapshot, checkPassword, () => fn(domain)))
        if (result && result.code && result.code !== 200) { sql.exec('ROLLBACK'); return result }
        if (write) {
          state.aiPreferences = prefs.value
          writeChanges(tables, before, flatten(state))
        }
        sql.exec('COMMIT')
        return result
      } catch (e) { sql.exec('ROLLBACK'); throw e }
    }
  }
}
module.exports = { openStore, defaultFile, APP_ID }
