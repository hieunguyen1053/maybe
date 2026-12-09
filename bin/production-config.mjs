import { mkdir, readFile, writeFile } from 'node:fs/promises'

const dryRun = process.argv.includes('--dry-run')
const d1Id = dryRun ? '00000000-0000-4000-8000-000000000001' : process.env.IFINANCE_D1_ID
const storeId = dryRun ? '00000000000040008000000000000002' : process.env.IFINANCE_SECRET_STORE_ID
const openAISecret = process.env.IFINANCE_OPENAI_SECRET
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
if (!uuid.test(d1Id ?? '') || !/^[0-9a-f]{32}$/i.test((storeId ?? '').replaceAll('-',''))) {
  throw new Error('Set IFINANCE_D1_ID and IFINANCE_SECRET_STORE_ID to the production resource IDs.')
}

const config = JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'))
delete config.$schema
config.name = 'ifinance-production'
config.main = '../config/routes.tsx'
config.assets.directory = '../dist/assets'
config.d1_databases = [{
  binding:'DB', database_name:'ifinance-production', database_id:d1Id, migrations_dir:'../db/d1',
}]
config.queues.producers[0].queue = 'ifinance-production-jobs'
config.queues.consumers[0].queue = 'ifinance-production-jobs'
config.queues.consumers[0].dead_letter_queue = 'ifinance-production-jobs-dead'
config.routes = [{pattern:'ifinance.logitropic.com',custom_domain:true}]
config.workers_dev = false
config.preview_urls = false
config.secrets_store_secrets = [{
  binding:'API_KEY_ENCRYPTION_KEY', store_id:storeId, secret_name:'ifinance-production-api-key-encryption',
}]
if (openAISecret) config.secrets_store_secrets.push({
  binding:'OPENAI_API_KEY', store_id:storeId, secret_name:openAISecret,
})

await mkdir(new URL('../.wrangler/',import.meta.url),{recursive:true})
const path = dryRun ? '.wrangler/production-dry-run.json' : '.wrangler/production.json'
await writeFile(new URL('../'+path,import.meta.url),JSON.stringify(config,null,2)+'\n')
console.log(path)
