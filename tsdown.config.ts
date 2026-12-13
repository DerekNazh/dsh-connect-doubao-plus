import type { UserConfig } from 'tsdown'

/**
 * 单一构建目标：Node ESM 库。
 *
 * 拆分自 dsh 插件后只剩服务端一半（请求 / 台账 / 换号），原来的 browser 目标
 * （CJS + react externals）已随 `src/client/` 一起删除。
 */
const config: UserConfig = {
  entry: ['src/standalone.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'lib',
  dts: true,
  clean: true,
  sourcemap: true,
  deps: { neverBundle: [/^node:/] },
}

export default config