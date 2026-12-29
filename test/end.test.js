'use strict'

const test = require('node:test')
const { join } = require('node:path')
const { fork } = require('node:child_process')
const fs = require('node:fs')
const proxyquire = require('proxyquire')
const SonicBoom = require('../')
const { file } = require('./helper')

for (const sync in [true, false]) {
  // Reset the umask for testing
  process.umask(0o000)

  test('end after reopen', (t, end) => {
    t.plan(4)

    const dest = file()
    const stream = new SonicBoom({ dest, minLength: 4096, sync })

    stream.once('ready', () => {
      t.assert.ok('ready emitted')
      const after = dest + '-moved'
      stream.reopen(after)
      stream.write('after reopen\n')
      stream.on('finish', () => {
        t.assert.ok('finish emitted')
        fs.readFile(after, 'utf8', (err, data) => {
          t.assert.ifError(err)
          t.assert.equal(data, 'after reopen\n')
          end()
        })
      })
      stream.end()
    })
  })

  test('end after 2x reopen', (t, end) => {
    t.plan(4)

    const dest = file()
    const stream = new SonicBoom({ dest, minLength: 4096, sync })

    stream.once('ready', () => {
      t.assert.ok('ready emitted')
      stream.reopen(dest + '-moved')
      const after = dest + '-moved-moved'
      stream.reopen(after)
      stream.write('after reopen\n')
      stream.on('finish', () => {
        t.assert.ok('finish emitted')
        fs.readFile(after, 'utf8', (err, data) => {
          t.assert.ifError(err)
          t.assert.equal(data, 'after reopen\n')
          end()
        })
      })
      stream.end()
    })
  })

  test('end if not ready', (t, end) => {
    t.plan(3)

    const dest = file()
    const stream = new SonicBoom({ dest, minLength: 4096, sync })
    const after = dest + '-moved'
    stream.reopen(after)
    stream.write('after reopen\n')
    stream.on('finish', () => {
      t.assert.ok('finish emitted')
      fs.readFile(after, 'utf8', (err, data) => {
        t.assert.ifError(err)
        t.assert.equal(data, 'after reopen\n')
        end()
      })
    })
    stream.end()
  })

  test('chunk data accordingly', (t, end) => {
    t.plan(2)

    const child = fork(join(__dirname, '..', 'fixtures', 'firehose.js'), { silent: true })
    const str = Buffer.alloc(10000).fill('a').toString()

    let data = ''

    child.stdout.on('data', function (chunk) {
      data += chunk.toString()
    })

    child.stdout.on('end', function () {
      t.assert.equal(data, str)
    })

    child.on('close', function (code) {
      t.assert.equal(code, 0)
      end()
    })
  })
}

test('end emits close after a close error without emitting finish', (t, end) => {
  const error = new Error('close failed')
  const fakeFs = Object.create(fs)
  fakeFs.close = (fd, cb) => fs.close(fd, () => cb(error))

  const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })
  const stream = new SonicBoom({ fd: fs.openSync(file(), 'w') })
  const events = []

  stream.on('finish', () => events.push('finish'))
  stream.on('close', () => events.push('close'))
  stream.on('error', (err) => {
    t.assert.strictEqual(err, error)
    events.push('error')
    setImmediate(() => {
      t.assert.deepStrictEqual(events, ['error', 'close'])
      end()
    })
  })

  stream.end()
})
