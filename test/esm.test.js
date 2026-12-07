'use strict'

const test = require('node:test')
const SonicBoom = require('../')

test('named and default exports are available from ESM', async (t) => {
  const mod = await import('../index.js')
  t.assert.strictEqual(mod.default, SonicBoom)
  t.assert.strictEqual(mod.SonicBoom, SonicBoom)
})
