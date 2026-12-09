/**
 * 用 esbuild 把 TS 源码与用例打成一个 Node ESM 包再执行。
 * 源码位于 frontend/src，测试位于本目录；输出写到独立临时目录，不污染源码树。
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { rm, mkdir } from 'node:fs/promises'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(here, '..', 'frontend', 'src')
const outDir = path.join(here, '.build')

// esbuild 装在 frontend 的 node_modules 里；ESM 不走 NODE_PATH，用绝对路径加载。
const esbuildUrl = pathToFileURL(
  path.resolve(here, '..', 'frontend', 'node_modules', 'esbuild', 'lib', 'main.js'),
).href
const { build } = await import(esbuildUrl)

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })
const outFile = path.join(outDir, 'trace.test.mjs')

await build({
  entryPoints: [path.join(here, 'trace.test.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: outFile,
  alias: {
    '@': srcDir,
  },
  logLevel: 'warning',
})

await import(pathToFileURL(outFile).href)
