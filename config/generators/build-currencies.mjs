import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parse } from 'yaml'

const root = resolve(import.meta.dirname, '../..')
const yaml = await readFile(resolve(root, 'config/currencies.yml'), 'utf8')
const currencies = parse(yaml)
await writeFile(resolve(root, 'app/models/currencies.generated.ts'), 'export const currencies = ' + JSON.stringify(currencies) + ' as const\n')
process.stdout.write(`Generated ${Object.keys(currencies).length} currencies.\n`)
