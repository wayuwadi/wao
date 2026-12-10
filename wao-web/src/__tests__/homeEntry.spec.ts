import { expect, it } from 'vitest'
import router from '@/router'
import HomeView from '@/views/HomeView.vue'
import NavigationView from '@/views/NavigationView.vue'

it('默认根路径直接落到今日首页，工作台使用独立路径', async () => {
  const load = (path: string) => {
    const { matched } = router.resolve(path)
    return matched[matched.length - 1]?.components?.default as () => Promise<{ default: unknown }>
  }
  expect((await load('/')()).default).toBe(HomeView)
  expect((await load('/navigation')()).default).toBe(NavigationView)
})
