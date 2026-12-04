import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { URL, fileURLToPath } from 'node:url'

const TYPES_DIR: string = fileURLToPath(new URL('../types/', import.meta.url))

// 只处理声明文件里的相对模块说明符：
// from './x'、export * from './x'、import('./x')
const RELATIVE_SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\2/g
const JS_SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\.js\2/g

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      yield* walk(path)
    } else if (entry.isFile() && entry.name.endsWith('.d.ts')) {
      yield path
    }
  }
}

function addJsExtension(content: string): string {
  return content.replace(
    RELATIVE_SPECIFIER,
    (match, prefix, quote, specifier) => {
      if (/\.[a-zA-Z0-9]+$/.test(specifier)) {
        return match
      } else {
        return `${prefix}${quote}${specifier}.js${quote}`
      }
    },
  )
}

function toCjsSpecifiers(content: string): string {
  return content.replace(
    JS_SPECIFIER,
    (_match, prefix, quote, specifier) => (
      `${prefix}${quote}${specifier}.cjs${quote}`
    ),
  )
}

for await (const file of walk(TYPES_DIR)) {
  const before = await readFile(file, 'utf8')
  const after = addJsExtension(before)

  if (after !== before) {
    await writeFile(file, after)
  }

  // CJS TypeScript 工程需要 .d.cts；其内部相对导入使用 .cjs。
  await writeFile(
    file.replace(/\.d\.ts$/, '.d.cts'),
    toCjsSpecifiers(after),
  )
}
