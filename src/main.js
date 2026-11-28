import Vue from 'vue'
import App from './App.vue'
import router from './router'
import store from './store'
import ElementUI from 'element-ui'
import 'element-ui/lib/theme-chalk/index.css'
import './styles/index.scss'
import { hasMenu } from './utils/perm'

// SQLite 模式使用同源 HTTP API；两种模式绝不同时写入或自动导入对方的数据。
if (window.ASTRA_DATA_MODE === 'mock') {
  const Mock = require('mockjs')
  Mock.setup({ timeout: '80-260' })
  require('./mock')(Mock.mock.bind(Mock), process.env.VUE_APP_BASE_API || '/api', true)
} else if (window.ASTRA_DATA_MODE !== 'sqlite') {
  // 配置脚本加载失败时不要静默退回假数据，以免误把 Mock 结果作为数据库验收。
  document.getElementById('app').textContent = '数据模式配置未加载，请刷新页面或重新构建前端。'
  throw new Error('runtime-config.js 未提供有效的数据模式')
}

Vue.use(ElementUI, { size: 'medium' })
Vue.config.productionTip = false

// B2：演示级页面入口权限控制（配合菜单/路由/API 校验）
Vue.prototype.$can = function (code) {
  return hasMenu(store.state.user.staff, code)
}
Vue.directive('perm', {
  inserted(el, binding) {
    if (binding.value && !hasMenu(store.state.user.staff, binding.value)) {
      el.parentNode && el.parentNode.removeChild(el)
    }
  }
})

// 暴露 store 供 E2E/调试断言使用（演示辅助，无安全影响）
window.__store = store

new Vue({
  router,
  store,
  render: (h) => h(App)
}).$mount('#app')
