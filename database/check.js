const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs')
const path = require('node:path')
const { defaultFile, APP_ID } = require('../server/store')

function check(file) {
  const db = new DatabaseSync(file,{ readOnly:true })
  try {
    if (db.prepare('PRAGMA application_id').get().application_id !== APP_ID) throw new Error('不是本项目的课程库')
    const integrity = db.prepare('PRAGMA integrity_check').all()
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || fk.length) throw new Error('完整性检查未通过；外键异常 '+fk.length+' 项')
    console.log('integrity_check: ok | foreign_key_check: 0 行')
    const queries = fs.readFileSync(path.join(__dirname,'queries.sql'),'utf8').split(/^-- name: /m).slice(1)
    for (const query of queries) {
      const [title,...body] = query.split(/\r?\n/)
      console.log('\n'+title)
      console.table(db.prepare(body.join('\n')).all())
    }
  } finally { db.close() }
}
if (require.main === module) {
  const file = path.resolve(process.argv[2] || process.env.HOSPITAL_DB || defaultFile)
  if (!fs.existsSync(file)) { console.error('未找到课程库：'+file+'；先运行 npm start 或提供已有库的路径（本命令不会创建库）'); process.exitCode = 1 }
  else check(file)
}
module.exports = { check }
