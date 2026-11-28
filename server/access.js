// 同一份角色/菜单数据驱动服务端授权。字典只供已登录的相关业务页面使用。
const basic = { departments: 'dept', staff: 'staff', wards: 'ward', beds: 'bed', medicines: 'medicine', stocks: 'stock', 'exam-items': 'exam', 'fee-items': 'fee' }
const out = ['visit','prescription','examapply','charge','dispense','report'].map(k => 'outpatient-'+k)
function allowed(db, actor, path, method) {
  const [group, id, action] = path.slice(5).split('/')
  const any = (...codes) => codes.some(code => db.canMenu(actor, code))
  const read = method === 'GET'
  if (Object.hasOwn(basic,group)) return any('basic-'+basic[group])
  switch (group) {
    case 'auth': return true
    case 'dashboard': case 'workbench': case 'todos': case 'reminders': return any('home')
    case 'patients': return any('patient-list')
    case 'timeline': return any('patient-timeline')
    case 'schedules': return read ? any('outpatient-schedule','outpatient-registration') : any('outpatient-schedule')
    case 'registrations': return read ? any('outpatient-registration','outpatient-visit') : any('outpatient-registration')
    case 'visits': return read ? any(...out) : action === 'report' ? any('outpatient-examapply','outpatient-report') :
      any('outpatient-'+({ charge:'charge', dispense:'dispense' }[action] || 'visit'))
    case 'fee-records': return any('outpatient-charge')
    case 'admissions': return read ? any('inpatient-admission','inpatient-order','inpatient-settlement') :
      any(action === 'discharge' || action === 'settle' ? 'inpatient-settlement' : 'inpatient-admission')
    case 'orders': return read ? any('inpatient-order','inpatient-settlement') : any('inpatient-order')
    case 'roles': return read ? any('system-role','system-menu') : any(action === 'menus' ? 'system-menu' : 'system-role')
    case 'menus': return any('system-menu')
    case 'system': return any('system-reset')
    case 'logs': return any('system-log')
    case 'audit-events': return any('system-audit')
    case 'ai':
      if (id === 'run' || (id === 'settings' && read)) return any('home','ai-center','ai-assistant','ai-forecast','ai-anomaly','ai-report','outpatient-visit')
      if (id === 'events' && !read) return any('ai-center') || db.find('aiEvents', action)?.actorStaffId === actor.id
      return any('ai-center')
    case 'options':
      if (id === 'patients') return any('patient-list','patient-timeline','outpatient-registration','inpatient-admission')
      if (id === 'adm-inside') return any('inpatient-order','inpatient-settlement')
      return ['departments','doctors','wards','beds','medicines','exam-items','fee-items'].includes(id)
    default: return false
  }
}
module.exports = allowed
