import { defineConfig } from 'vitest/config'

/** 单元测试只跑纯逻辑与 store，不启动 jsdom、不访问网络 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
