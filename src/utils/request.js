// ===== Axios 封装：统一响应拦截、错误提示 =====
import axios from 'axios'
import { Message } from 'element-ui'
import { getToken, clearToken } from './auth'

const service = axios.create({
  baseURL: process.env.VUE_APP_BASE_API || '/api',
  timeout: 15000
})

service.interceptors.request.use((config) => {
  const token = getToken()
  if (token) {
    config.headers = config.headers || {}
    config.headers['X-Token'] = token
  }
  return config
})

service.interceptors.response.use(
  (response) => {
    const res = response.data
    if (res && typeof res === 'object' && 'code' in res) {
      if (res.code === 200) return res.data
      if (res.code === 401) {
        clearToken()
        if (window.location.hash.indexOf('#/login') === -1) {
          window.location.hash = '#/login'
        }
        Message.error(res.msg || '登录状态已失效')
        return Promise.reject(new Error(res.msg || '登录状态已失效'))
      }
      if (res.code === 403) {
        Message.error(res.msg || '无权限访问（演示级 RBAC）')
        return Promise.reject(new Error(res.msg || '无权限访问'))
      }
      Message.error(res.msg || '操作失败')
      return Promise.reject(new Error(res.msg || '操作失败'))
    }
    return res
  },
  (error) => {
    if (error.response && error.response.status === 401) {
      clearToken()
      if (window.location.hash.indexOf('#/login') === -1) window.location.hash = '#/login'
    }
    const msg =
      (error.response && error.response.data && error.response.data.msg) ||
      error.message ||
      '网络异常，请稍后重试'
    Message.error(msg)
    return Promise.reject(error)
  }
)

export default service
