'use strict'

const test = require('node:test')
const fs = require('fs')
const { once } = require('node:events')
const proxyquire = require('proxyquire')
const { file } = require('./helper')

test('fsync with sync', (t, end) => {
  t.plan(5)

  const fakeFs = Object.create(fs)
  fakeFs.fsyncSync = function (fd) {
    t.assert.ok('fake fs.fsyncSync called')
    return fs.fsyncSync(fd)
  }
  const SonicBoom = proxyquire('../', {
    'node:fs': fakeFs
  })

  const dest = file()
  const fd = fs.openSync(dest, 'w')
  const stream = new SonicBoom({ fd, sync: true, fsync: true })

  t.assert.ok(stream.write('hello world\n'))
  t.assert.ok(stream.write('something else\n'))

  stream.end()

  const data = fs.readFileSync(dest, 'utf8')
  t.assert.equal(data, 'hello world\nsomething else\n')

  end()
})

test('fsync with async', (t, end) => {
  t.plan(7)

  const fakeFs = Object.create(fs)
  fakeFs.fsyncSync = function (fd) {
    t.assert.ok('fake fs.fsyncSync called')
    return fs.fsyncSync(fd)
  }
  const SonicBoom = proxyquire('../', {
    'node:fs': fakeFs
  })

  const dest = file()
  const fd = fs.openSync(dest, 'w')
  const stream = new SonicBoom({ fd, fsync: true })

  t.assert.ok(stream.write('hello world\n'))
  t.assert.ok(stream.write('something else\n'))

  stream.end()

  stream.on('finish', () => {
    fs.readFile(dest, 'utf8', (err, data) => {
      t.assert.ifError(err)
      t.assert.equal(data, 'hello world\nsomething else\n')
      end()
    })
  })
  stream.on('close', () => {
    t.assert.ok('close emitted')
  })
})

for (const sync of [true, false]) {
  test('fsync after write ignores EINVAL (sync: ' + sync + ')', async (t) => {
    const fakeFs = Object.create(fs)
    fakeFs.fsyncSync = function () {
      throw Object.assign(new Error('descriptor does not support fsync'), { code: 'EINVAL' })
    }
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })
    const dest = file()
    const fd = fs.openSync(dest, 'w')
    const stream = new SonicBoom({ fd, sync, fsync: true })
    t.after(() => stream.destroy())

    const drained = once(stream, 'drain')
    stream.write('hello world\n')
    await drained
    const closed = once(stream, 'close')
    stream.end()
    await closed
    t.assert.equal(fs.readFileSync(dest, 'utf8'), 'hello world\n')
  })

  test('fsync after write emits real I/O errors (sync: ' + sync + ')', async (t) => {
    const ioError = Object.assign(new Error('fsync failed'), { code: 'EIO' })
    const fakeFs = Object.create(fs)
    let calls = 0
    fakeFs.fsyncSync = function (fd) {
      if (++calls === 1) throw ioError
      return fs.fsyncSync(fd)
    }
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })
    const dest = file()
    const fd = fs.openSync(dest, 'w')
    const stream = new SonicBoom({ fd, sync, fsync: true })
    t.after(() => stream.destroy())

    const failed = once(stream, 'error')
    stream.write('first\n')
    const [err] = await failed
    t.assert.equal(err, ioError)

    const drained = once(stream, 'drain')
    stream.write('second\n')
    await drained
    const closed = once(stream, 'close')
    stream.end()
    await closed
    t.assert.equal(fs.readFileSync(dest, 'utf8'), 'first\nsecond\n')
  })
}
