import { afterEach, expect, test, vi } from 'vitest'
import { enrich } from '../../app/models/provider/openai'
import type { Bindings } from '../../config/worker_types'

const data = { entries: [{ id: 'one', description: 'Coffee', amount: '12000', classification: 'expense' as const, merchant: null }], candidates: [{ id: 'food', name: 'Ăn uống' }] }

afterEach(() => vi.unstubAllGlobals())

test('reads the secret binding and uses GPT-6 Luna or the configured override', async () => {
  const fetch = vi.fn(async () => Response.json({
    object: 'response', status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: '{"categorizations":[{"transaction_id":"one","category_name":"Ăn uống"}]}', annotations: [] }] }],
  }))
  vi.stubGlobal('fetch', fetch)
  const base = { OPENAI_API_KEY: { get: async () => 'test-key' } } as unknown as Bindings
  await expect(enrich(base, 'category', data)).resolves.toEqual([{ id: 'one', value: 'Ăn uống' }])
  await expect(enrich({ ...base, OPENAI_MODEL: 'test-model' }, 'category', data)).resolves.toHaveLength(1)
  expect(JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toMatchObject({
    model: 'gpt-6-luna', store: false, text: { format: { type: 'json_schema', strict: true } },
  })
  expect(JSON.parse((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toMatchObject({ model: 'test-model' })
})

test('fails explicitly without a key or with malformed model output', async () => {
  await expect(enrich({} as Bindings, 'merchant', data)).rejects.toThrow('OPENAI_API_KEY')
  vi.stubGlobal('fetch', async () => Response.json({
    object: 'response', status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: '{"merchants":[{"transaction_id":"other","business_name":"Business","business_url":"example.test"}]}' }] }],
  }))
  await expect(enrich({ OPENAI_API_KEY: { get: async () => 'test-key' } } as unknown as Bindings, 'category', data)).rejects.toThrow('không hợp lệ')
})
