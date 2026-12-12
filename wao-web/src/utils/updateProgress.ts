// Stages reflect build events. Their durations vary and cached packages skip steps.
export const buildStages = {
  prepare: { label: '准备中', title: '正在启动后台升级' },
  sync: { label: '同步中', title: '正在同步最新代码' },
  waiting: { label: '等待中', title: '正在等待已有构建完成' },
  check: { label: '检查中', title: '正在检查依赖并运行测试' },
  package: { label: '打包中', title: '正在打包 Mac 应用' },
  verify: { label: '验签中', title: '正在验证更新包签名' },
} as const

export type BuildStage = keyof typeof buildStages
