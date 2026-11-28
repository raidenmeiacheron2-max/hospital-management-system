const http = require('node:http')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const registerRoutes = require('../src/mock')
const allowed = require('./access')

const routes = []
registerRoutes((re,method,fn) => routes.push({ re, method: method.toUpperCase(), fn }), '/api')
const fail = (code,msg) => ({ code, msg })
const wrap = data => ({ code: 200, msg: 'success', data })
const mime = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg',
  '.gif':'image/gif', '.svg':'image/svg+xml', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf', '.ico':'image/x-icon' }

async function input(req) {
  const chunks = []
  let n = 0
  for await (const c of req) {
    if ((n += c.length) > 256 * 1024) throw fail(413,'请求体过大')
    chunks.push(c)
  }
  const s = Buffer.concat(chunks).toString('utf8') || '{}'
  let value
  try { value = JSON.parse(s) } catch { throw fail(400,'JSON 格式错误') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(400,'需要 JSON 对象')
  return value
}

function json(res, result) {
  const status = result.code || 200
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' })
  // 包括原有扩展的嵌套审计快照：口令和散列均不允许出现在 HTTP 响应。
  res.end(JSON.stringify(result, (k,v) => k === 'password' || k === 'passwordHash' ? undefined : v))
}

function serveAsset(req,res,url,root) {
  if (!['GET','HEAD'].includes(req.method)) return json(res,fail(405,'只允许读取静态文件'))
  if (url.pathname === '/runtime-config.js') {
    res.writeHead(200, { 'Content-Type':'application/javascript; charset=utf-8', 'Cache-Control':'no-store' })
    return res.end(req.method === 'HEAD' ? undefined : "window.ASTRA_DATA_MODE = 'sqlite';")
  }
  const file = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
  const ext = path.extname(file)
  if (!Object.hasOwn(mime,ext) || file.includes('\\') || file.includes(':') || file.includes('\0')) return json(res,fail(404,'文件不存在'))
  const candidate = path.resolve(root,'.'+file)
  if (!candidate.startsWith(root+path.sep) || !fs.existsSync(candidate)) return json(res,fail(404,'文件不存在；首次运行请先构建前端'))
  const real = fs.realpathSync(candidate)
  if (!real.startsWith(fs.realpathSync(root)+path.sep) || !fs.statSync(real).isFile()) return json(res,fail(404,'文件不存在'))
  res.writeHead(200, { 'Content-Type':mime[ext], 'X-Content-Type-Options':'nosniff', 'Cache-Control':ext === '.html' ? 'no-store' : 'no-cache' })
  if (req.method === 'HEAD') return res.end()
  fs.createReadStream(real).on('error', () => res.destroy()).pipe(res)
}

function createApp(store, dist = path.join(__dirname,'../dist')) {
  const sessions = new Map()
  return http.createServer(async (req,res) => {
    try {
      const origin = 'http://' + req.headers.host
      if (!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname)) return json(res,fail(403,'仅允许本机访问'))
      if (req.headers.origin && req.headers.origin !== origin) return json(res,fail(403,'不接受跨来源请求'))
      const url = new URL(req.url,origin)
      if (!url.pathname.startsWith('/api/')) return serveAsset(req,res,url,path.resolve(dist))
      const endpoint = url.pathname
      const method = req.method
      const login = endpoint === '/api/auth/login' && method === 'POST'
      const token = req.headers['x-token']
      const session = sessions.get(token)
      if (!login && (!session || session.until <= Date.now())) {
        if (session) sessions.delete(token)
        return json(res,fail(401,'请重新登录'))
      }
      const route = routes.find(r => r.method === method && r.re.test(endpoint+url.search))
      if (!route) return json(res,fail(404,'接口不存在'))
      const body = method === 'GET' ? {} : await input(req)
      const result = store.run(method !== 'GET', db => {
        if (!login) {
          const actor = db.find('staff',session.id)
          if (!actor?.enabled) return fail(401,'账号已停用或不存在')
          db.setCurrentActor(actor)
          if (!allowed(db,actor,endpoint,method)) return fail(403,'当前角色没有此业务权限')
          if (endpoint === '/api/auth/profile') return wrap(db.profileOf('mock-token-'+actor.id))
          if (endpoint === '/api/auth/logout') return wrap({})
          if (endpoint.startsWith('/api/todos') && !db.canMenu(actor,'*')) {
            if (endpoint === '/api/todos' && method === 'GET') url.searchParams.set('ownerStaffId',actor.id)
            if (endpoint === '/api/todos' && method === 'POST') body.ownerStaffId = actor.id
            const id = endpoint.split('/')[3]
            if (id && id !== 'suggest-priority' && db.find('todos',id)?.ownerStaffId !== actor.id) return fail(403,'仅可修改自己的待办')
          }
        }
        return route.fn({ url:endpoint+url.search, body:JSON.stringify(body), headers:req.headers })
      })
      if (login) {
        if (result.code !== 200) return json(res,fail(401,'账号、密码无效或账号已停用'))
        for (const [k,v] of sessions) if (v.until <= Date.now()) sessions.delete(k)
        result.data.token = randomBytes(32).toString('hex')
        sessions.set(result.data.token,{ id:result.data.staff.id, until:Date.now()+8*3600*1000 })
      } else if (result.code === 200 && endpoint === '/api/auth/logout') sessions.delete(token)
      else if (result.code === 200 && endpoint === '/api/system/reset') {
        sessions.clear()
        if (session.id === 's0') sessions.set(token,session)
      }
      if (result.code === 500) result.code = 422 // 原业务层的校验失败，不是服务器崩溃
      json(res,result)
    } catch (e) {
      if (Number.isInteger(e.code) && e.msg) return json(res,e)
      if (e.code === 'ERR_SQLITE_ERROR' || /排班|重复主键/.test(e.message)) {
        if (e.errcode === 5) return json(res,fail(503,'数据库繁忙，请重试'))
        if ((e.errcode & 255) === 19 || !e.errcode) return json(res,fail(409,'记录不满足数据库完整性约束，操作已回滚'))
      }
      if (e instanceof URIError) return json(res,fail(400,'请求路径无效'))
      console.error('课程 API 请求失败：', e.code || e.name) // 不记录 URL 参数或诊疗内容
      json(res,fail(500,'服务端处理失败，未提交本次操作'))
    }
  })
}
module.exports = { createApp }
