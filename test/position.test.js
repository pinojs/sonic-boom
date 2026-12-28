'use strict'

const test = require('node:test')
const fs = require('node:fs')
const proxyquire = require('proxyquire')
const { file } = require('./helper')

function parseWriteArgs (buf, args) {
  if (Buffer.isBuffer(buf)) {
    if (args.length >= 3 && typeof args[0] === 'number' && typeof args[1] === 'number') {
      return { offset: args[0], length: args[1], position: args[2] }
    }
    return { offset: 0, length: buf.length, position: undefined }
  }
  if (args.length >= 2 && (typeof args[0] === 'number' || args[0] === null)) {
    return { offset: 0, length: Buffer.byteLength(buf), position: args[0], encoding: args[1] }
  }
  return { offset: 0, length: Buffer.byteLength(buf), position: undefined, encoding: args[0] }
}

for (const sync of [true, false]) {
  for (const contentMode of ['utf8', 'buffer']) {
    const toData = (str) => contentMode === 'buffer' ? Buffer.from(str) : str

    test(`explicit position advances by byte length with append: false (sync: ${sync}, ${contentMode})`, (t, end) => {
      const positions = []
      const fakeFs = Object.create(fs)
      const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

      if (sync) {
        fakeFs.writeSync = function (fd, buf, ...args) {
          const parsed = parseWriteArgs(buf, args)
          positions.push(parsed.position)
          if (Buffer.isBuffer(buf)) {
            return fs.writeSync(fd, buf, parsed.offset, parsed.length, parsed.position)
          }
          return fs.writeSync(fd, buf, parsed.position, parsed.encoding)
        }
      } else {
        fakeFs.write = function (fd, buf, ...args) {
          const cb = args.pop()
          const parsed = parseWriteArgs(buf, args)
          positions.push(parsed.position)
          if (Buffer.isBuffer(buf)) {
            return fs.write(fd, buf, parsed.offset, parsed.length, parsed.position, cb)
          }
          return fs.write(fd, buf, parsed.position, parsed.encoding, cb)
        }
      }

      const dest = file()
      fs.writeFileSync(dest, 'old content\n')
      const stream = new SonicBoom({ dest, append: false, sync, contentMode, minLength: 0 })

      const first = 'héllo🌍\n'
      const second = 'world\n'

      stream.write(toData(first))
      stream.once('drain', () => {
        stream.write(toData(second))
        stream.end()
      })

      stream.on('close', () => {
        t.assert.deepStrictEqual(positions, [0, Buffer.byteLength(first)])
        t.assert.equal(fs.readFileSync(dest, 'utf8'), first + second)
        end()
      })
    })

    test(`partial writes and retries advance position by written bytes only (sync: ${sync}, ${contentMode})`, (t, end) => {
      const positions = []
      const fakeFs = Object.create(fs)
      const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

      let call = 0
      const perform = (fd, buf, parsed) => {
        call++
        positions.push(parsed.position)
        const asBuf = Buffer.isBuffer(buf)
          ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
          : Buffer.from(buf, parsed.encoding || 'utf8')

        if (call === 1) {
          // Simulate partial write of 5 bytes
          return fs.writeSync(fd, asBuf, 0, 5, parsed.position)
        }
        if (call === 2) {
          // Simulate 0-byte write
          return 0
        }
        if (call === 3) {
          // Simulate transient EAGAIN
          const err = new Error('EAGAIN')
          err.code = 'EAGAIN'
          throw err
        }
        return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
      }

      if (sync) {
        fakeFs.writeSync = function (fd, buf, ...args) {
          return perform(fd, buf, parseWriteArgs(buf, args))
        }
      } else {
        fakeFs.write = function (fd, buf, ...args) {
          const cb = args.pop()
          const parsed = parseWriteArgs(buf, args)
          try {
            const n = perform(fd, buf, parsed)
            process.nextTick(cb, null, n)
          } catch (err) {
            process.nextTick(cb, err)
          }
        }
      }

      const dest = file()
      const stream = new SonicBoom({
        dest,
        append: false,
        sync,
        contentMode,
        minLength: 0
      })

      const first = 'hello world\n'
      const second = 'again\n'

      stream.write(toData(first))
      stream.once('drain', () => {
        stream.write(toData(second))
        stream.end()
      })

      stream.on('close', () => {
        // Call 1: partial 5 bytes at 0
        // Call 2: 0 bytes at 5
        // Call 3: EAGAIN at 5
        // Call 4: remaining 7 bytes at 5
        // Call 5: second chunk at 12
        t.assert.deepStrictEqual(positions, [0, 5, 5, 5, 12])
        t.assert.equal(fs.readFileSync(dest, 'utf8'), first + second)
        end()
      })
    })

    test(`flushSync passes explicit position and handles partial writes (sync: ${sync}, ${contentMode})`, (t, end) => {
      const positions = []
      const fakeFs = Object.create(fs)
      const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

      let firstCall = true
      fakeFs.writeSync = function (fd, buf, ...args) {
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        const asBuf = Buffer.isBuffer(buf)
          ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
          : Buffer.from(buf, parsed.encoding || 'utf8')
        if (firstCall) {
          firstCall = false
          return fs.writeSync(fd, asBuf, 0, 5, parsed.position)
        }
        return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
      }

      const dest = file()
      const stream = new SonicBoom({ dest, append: false, sync, contentMode, minLength: 4096 })

      const start = () => {
        stream.write(toData('hello world\n'))
        stream.flushSync()
        stream.write(toData('next\n'))
        stream.flushSync()
        t.assert.deepStrictEqual(positions, [0, 5, 12])
        t.assert.equal(fs.readFileSync(dest, 'utf8'), 'hello world\nnext\n')
        stream.end()
        stream.on('close', end)
      }

      if (sync) {
        start()
      } else {
        stream.once('ready', start)
      }
    })

    test(`append: true passes null position (sync: ${sync}, ${contentMode})`, (t, end) => {
      const positions = []
      const fakeFs = Object.create(fs)
      const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

      if (sync) {
        fakeFs.writeSync = function (fd, buf, ...args) {
          const parsed = parseWriteArgs(buf, args)
          positions.push(parsed.position)
          if (Buffer.isBuffer(buf)) {
            return fs.writeSync(fd, buf, parsed.offset, parsed.length, parsed.position)
          }
          return fs.writeSync(fd, buf, parsed.position, parsed.encoding)
        }
      } else {
        fakeFs.write = function (fd, buf, ...args) {
          const cb = args.pop()
          const parsed = parseWriteArgs(buf, args)
          positions.push(parsed.position)
          if (Buffer.isBuffer(buf)) {
            return fs.write(fd, buf, parsed.offset, parsed.length, parsed.position, cb)
          }
          return fs.write(fd, buf, parsed.position, parsed.encoding, cb)
        }
      }

      const dest = file()
      fs.writeFileSync(dest, 'existing\n')
      const stream = new SonicBoom({ dest, append: true, sync, contentMode, minLength: 0 })

      stream.write(toData('appended\n'))
      stream.end()

      stream.on('close', () => {
        t.assert.deepStrictEqual(positions, [null])
        t.assert.equal(fs.readFileSync(dest, 'utf8'), 'existing\nappended\n')
        end()
      })
    })
  }

  test(`external fd passes null position even with append: false (sync: ${sync})`, (t, end) => {
    const positions = []
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    if (sync) {
      fakeFs.writeSync = function (fd, buf, ...args) {
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.writeSync(fd, buf, parsed.position, parsed.encoding)
      }
    } else {
      fakeFs.write = function (fd, buf, ...args) {
        const cb = args.pop()
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.write(fd, buf, parsed.position, parsed.encoding, cb)
      }
    }

    const dest = file()
    const fd = fs.openSync(dest, 'w')
    fs.writeSync(fd, 'prefix\n')
    const stream = new SonicBoom({ fd, append: false, sync, minLength: 0 })

    stream.write('after\n')
    stream.end()

    stream.on('close', () => {
      t.assert.deepStrictEqual(positions, [null])
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'prefix\nafter\n')
      end()
    })
  })

  test(`reopen resets position to 0 on success and keeps it on failure (sync: ${sync})`, (t, end) => {
    const positions = []
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    if (sync) {
      fakeFs.writeSync = function (fd, buf, ...args) {
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.writeSync(fd, buf, parsed.position, parsed.encoding)
      }
    } else {
      fakeFs.write = function (fd, buf, ...args) {
        const cb = args.pop()
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.write(fd, buf, parsed.position, parsed.encoding, cb)
      }
    }

    const dest = file()
    const after = file()
    const stream = new SonicBoom({ dest, append: false, sync, minLength: 0 })
    stream.on('error', () => {})

    stream.write('first\n') // 6 bytes at 0
    stream.once('drain', () => {
      // Force reopen failure
      const origOpen = fakeFs.open
      const origOpenSync = fakeFs.openSync
      if (sync) {
        fakeFs.openSync = () => { throw new Error('open error') }
      } else {
        fakeFs.open = (file, flags, mode, cb) => process.nextTick(cb, new Error('open error'))
      }

      if (sync) {
        t.assert.throws(() => stream.reopen(after), /open error/)
      } else {
        stream.reopen(after)
      }

      setImmediate(() => {
        fakeFs.open = origOpen
        fakeFs.openSync = origOpenSync

        stream.write('still-old\n') // 10 bytes at 6
        stream.once('drain', () => {
          stream.reopen(after)
          stream.once('ready', () => {
            stream.write('new-file\n') // 9 bytes at 0
            stream.once('drain', () => {
              stream.write('more\n') // 5 bytes at 9
              stream.end()
            })
          })
        })
      })
    })

    stream.on('close', () => {
      t.assert.deepStrictEqual(positions, [0, 6, 0, 9])
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'first\nstill-old\n')
      t.assert.equal(fs.readFileSync(after, 'utf8'), 'new-file\nmore\n')
      end()
    })
  })

  test(`non-file dest with append: false passes null position (sync: ${sync})`, (t, end) => {
    const positions = []
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    if (sync) {
      fakeFs.fstatSync = () => ({ isFile: () => false, size: 0 })
      fakeFs.writeSync = function (fd, buf, ...args) {
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.writeSync(fd, buf, parsed.position, parsed.encoding)
      }
    } else {
      fakeFs.fstat = (fd, cb) => process.nextTick(cb, null, { isFile: () => false, size: 0 })
      fakeFs.write = function (fd, buf, ...args) {
        const cb = args.pop()
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.write(fd, buf, parsed.position, parsed.encoding, cb)
      }
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, sync, minLength: 0 })

    stream.write('line\n')
    stream.end()

    stream.on('close', () => {
      t.assert.deepStrictEqual(positions, [null])
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'line\n')
      end()
    })
  })

  test(`initial position uses fstat size for regular file with append: false (sync: ${sync})`, (t, end) => {
    const positions = []
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    if (sync) {
      fakeFs.fstatSync = () => ({ isFile: () => true, size: 10 })
      fakeFs.writeSync = function (fd, buf, ...args) {
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.writeSync(fd, buf, parsed.position, parsed.encoding)
      }
    } else {
      fakeFs.fstat = (fd, cb) => process.nextTick(cb, null, { isFile: () => true, size: 10 })
      fakeFs.write = function (fd, buf, ...args) {
        const cb = args.pop()
        const parsed = parseWriteArgs(buf, args)
        positions.push(parsed.position)
        return fs.write(fd, buf, parsed.position, parsed.encoding, cb)
      }
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, sync, minLength: 0 })

    stream.write('abc')
    stream.once('drain', () => {
      stream.write('de')
      stream.end()
    })

    stream.on('close', () => {
      t.assert.deepStrictEqual(positions, [10, 13])
      end()
    })
  })

  test(`sequential writes succeed when underlying fd cursor does not advance (sync: ${sync})`, (t, end) => {
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    // Simulate UV_USE_IO_URING where the OS fd position never advances unless
    // an explicit position argument is supplied (null always writes at 0).
    const writeAtPos = (fd, buf, parsed) => {
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      const pos = parsed.position === null || parsed.position === undefined ? 0 : parsed.position
      return fs.writeSync(fd, asBuf, 0, asBuf.length, pos)
    }

    if (sync) {
      fakeFs.writeSync = (fd, buf, ...args) => writeAtPos(fd, buf, parseWriteArgs(buf, args))
    } else {
      fakeFs.write = (fd, buf, ...args) => {
        const cb = args.pop()
        const n = writeAtPos(fd, buf, parseWriteArgs(buf, args))
        process.nextTick(cb, null, n)
      }
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, sync, minLength: 0 })

    stream.write('chunk1-')
    stream.once('drain', () => {
      stream.write('chunk2-')
      stream.once('drain', () => {
        stream.write('chunk3')
        stream.end()
      })
    })

    stream.on('close', () => {
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'chunk1-chunk2-chunk3')
      end()
    })
  })
}

for (const contentMode of ['utf8', 'buffer']) {
  const toData = (str) => contentMode === 'buffer' ? Buffer.from(str) : str

  test(`flushSync during in-flight async write reserves offset without overwrite or NUL holes (${contentMode})`, (t, end) => {
    const writeCalls = []
    const syncCalls = []
    const pending = []
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    fakeFs.write = function (fd, buf, ...args) {
      const cb = args.pop()
      const parsed = parseWriteArgs(buf, args)
      writeCalls.push(parsed.position)
      const asBuf = Buffer.isBuffer(buf)
        ? Buffer.from(buf.subarray(parsed.offset, parsed.offset + parsed.length))
        : Buffer.from(buf, parsed.encoding || 'utf8')
      if (writeCalls.length <= 2) {
        pending.push((limit = asBuf.length) => {
          const n = fs.writeSync(fd, asBuf, 0, limit, parsed.position)
          cb(null, n)
        })
        return
      }
      const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
      process.nextTick(cb, null, n)
    }

    fakeFs.writeSync = function (fd, buf, ...args) {
      const parsed = parseWriteArgs(buf, args)
      syncCalls.push(parsed.position)
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false, contentMode })

    stream.once('ready', () => {
      stream.write(toData('in flight\n'))
      t.assert.equal(stream._writing, true)
      stream.write(toData('queued\n'))
      stream.flushSync()

      // Complete async write in two partial chunks: 4 bytes then 6 bytes.
      pending.shift()(4)
      pending.shift()()

      stream.write(toData('END\n'))
      stream.end()
    })

    stream.on('close', () => {
      t.assert.deepStrictEqual(writeCalls, [0, 4, 17])
      t.assert.deepStrictEqual(syncCalls, [10])
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'in flight\nqueued\nEND\n')
      end()
    })
  })
}

test('multiple flushSync calls during in-flight async write stay contiguous', (t, end) => {
  const writeCalls = []
  const syncCalls = []
  const pending = []
  const fakeFs = Object.create(fs)
  const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

  fakeFs.write = function (fd, buf, ...args) {
    const cb = args.pop()
    const parsed = parseWriteArgs(buf, args)
    writeCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? Buffer.from(buf.subarray(parsed.offset, parsed.offset + parsed.length))
      : Buffer.from(buf, parsed.encoding || 'utf8')
    if (writeCalls.length === 1) {
      pending.push(() => {
        const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
        cb(null, n)
      })
      return
    }
    const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    process.nextTick(cb, null, n)
  }

  fakeFs.writeSync = function (fd, buf, ...args) {
    const parsed = parseWriteArgs(buf, args)
    syncCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
      : Buffer.from(buf, parsed.encoding || 'utf8')
    return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
  }

  const dest = file()
  const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false })

  stream.once('ready', () => {
    stream.write('in flight\n')
    stream.write('q1\n')
    stream.flushSync()
    stream.write('q2\n')
    stream.flushSync()

    pending.shift()()
    stream.write('END\n')
    stream.end()
  })

  stream.on('close', () => {
    t.assert.deepStrictEqual(writeCalls, [0, 16])
    t.assert.deepStrictEqual(syncCalls, [10, 13])
    t.assert.equal(fs.readFileSync(dest, 'utf8'), 'in flight\nq1\nq2\nEND\n')
    end()
  })
})

test('flushSync during EAGAIN retry after earlier in-flight flushSync preserves windows', (t, end) => {
  const writeCalls = []
  const syncCalls = []
  let failPending
  const fakeFs = Object.create(fs)
  const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

  fakeFs.write = function (fd, buf, ...args) {
    const cb = args.pop()
    const parsed = parseWriteArgs(buf, args)
    writeCalls.push(parsed.position)
    if (writeCalls.length === 1) {
      failPending = () => {
        const err = new Error('EAGAIN')
        err.code = 'EAGAIN'
        cb(err)
      }
      return
    }
    const asBuf = Buffer.isBuffer(buf)
      ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
      : Buffer.from(buf, parsed.encoding || 'utf8')
    const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    process.nextTick(cb, null, n)
  }

  fakeFs.writeSync = function (fd, buf, ...args) {
    const parsed = parseWriteArgs(buf, args)
    syncCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
      : Buffer.from(buf, parsed.encoding || 'utf8')
    return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
  }

  const dest = file()
  const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false })

  stream.once('ready', () => {
    stream.write('in flight\n')
    stream.write('q1\n')
    stream.flushSync()

    // Trigger EAGAIN so the retry timer is scheduled.
    failPending()
    t.assert.ok(stream._retryTimer !== null)

    stream.write('q2\n')
    stream.flushSync()

    stream.write('END\n')
    stream.end()
  })

  stream.on('close', () => {
    t.assert.deepStrictEqual(writeCalls, [0, 16])
    t.assert.deepStrictEqual(syncCalls, [10, 0, 13])
    t.assert.equal(fs.readFileSync(dest, 'utf8'), 'in flight\nq1\nq2\nEND\n')
    end()
  })
})

test('flushSync from write listener after earlier in-flight flushSync preserves windows', (t, end) => {
  const writeCalls = []
  const syncCalls = []
  let completePartial
  const fakeFs = Object.create(fs)
  const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

  fakeFs.write = function (fd, buf, ...args) {
    const cb = args.pop()
    const parsed = parseWriteArgs(buf, args)
    writeCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? Buffer.from(buf.subarray(parsed.offset, parsed.offset + parsed.length))
      : Buffer.from(buf, parsed.encoding || 'utf8')
    if (writeCalls.length === 1) {
      completePartial = () => {
        const n = fs.writeSync(fd, asBuf, 0, 4, parsed.position)
        cb(null, n)
      }
      return
    }
    const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    process.nextTick(cb, null, n)
  }

  fakeFs.writeSync = function (fd, buf, ...args) {
    const parsed = parseWriteArgs(buf, args)
    syncCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
      : Buffer.from(buf, parsed.encoding || 'utf8')
    return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
  }

  const dest = file()
  const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false })

  stream.once('write', (n) => {
    t.assert.equal(n, 4)
    stream.write('q2\n')
    stream.flushSync()
  })

  stream.once('ready', () => {
    stream.write('in flight\n')
    stream.write('q1\n')
    stream.flushSync()

    completePartial()

    stream.write('END\n')
    stream.end()
  })

  stream.on('close', () => {
    t.assert.deepStrictEqual(writeCalls, [0, 16])
    t.assert.deepStrictEqual(syncCalls, [10, 4, 13])
    t.assert.equal(fs.readFileSync(dest, 'utf8'), 'in flight\nq1\nq2\nEND\n')
    end()
  })
})

for (const contentMode of ['utf8', 'buffer']) {
  const toData = (str) => contentMode === 'buffer' ? Buffer.from(str) : str

  test(`flushSync during EAGAIN retry without prior in-flight flushSync advances _pos (${contentMode})`, (t, end) => {
    const writeCalls = []
    const syncCalls = []
    let failPending
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    fakeFs.write = function (fd, buf, ...args) {
      const cb = args.pop()
      const parsed = parseWriteArgs(buf, args)
      writeCalls.push(parsed.position)
      if (writeCalls.length === 1) {
        failPending = () => {
          const err = new Error('EAGAIN')
          err.code = 'EAGAIN'
          cb(err)
        }
        return
      }
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
      process.nextTick(cb, null, n)
    }

    fakeFs.writeSync = function (fd, buf, ...args) {
      const parsed = parseWriteArgs(buf, args)
      syncCalls.push(parsed.position)
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false, contentMode })

    stream.once('ready', () => {
      stream.write(toData('hello')) // 5 bytes
      failPending()
      t.assert.ok(stream._retryTimer !== null)

      stream.flushSync()
      stream.write(toData('world')) // must start at 5, not 0
      stream.end()
    })

    stream.on('close', () => {
      t.assert.deepStrictEqual(syncCalls, [0])
      t.assert.deepStrictEqual(writeCalls, [0, 5])
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'helloworld')
      end()
    })
  })
}

test('flushSync from write listener with partial sync writes advances _pos cleanly', (t, end) => {
  const writeCalls = []
  const syncCalls = []
  let completePartial
  let firstSync = true
  const fakeFs = Object.create(fs)
  const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

  fakeFs.write = function (fd, buf, ...args) {
    const cb = args.pop()
    const parsed = parseWriteArgs(buf, args)
    writeCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? Buffer.from(buf.subarray(parsed.offset, parsed.offset + parsed.length))
      : Buffer.from(buf, parsed.encoding || 'utf8')
    if (writeCalls.length === 1) {
      completePartial = () => {
        const n = fs.writeSync(fd, asBuf, 0, 4, parsed.position)
        cb(null, n)
      }
      return
    }
    const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    process.nextTick(cb, null, n)
  }

  fakeFs.writeSync = function (fd, buf, ...args) {
    const parsed = parseWriteArgs(buf, args)
    syncCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
      : Buffer.from(buf, parsed.encoding || 'utf8')
    if (firstSync) {
      firstSync = false
      // Write only 2 of remaining 6 bytes synchronously
      return fs.writeSync(fd, asBuf, 0, 2, parsed.position)
    }
    return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
  }

  const dest = file()
  const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false, contentMode: 'buffer' })

  stream.once('write', (n) => {
    t.assert.equal(n, 4)
    stream.write(Buffer.from('XYZ'))
    stream.flushSync()
  })

  stream.once('ready', () => {
    stream.write(Buffer.from('0123456789')) // 10 bytes
    completePartial()
    stream.write(Buffer.from('END')) // must start at 13
    stream.end()
  })

  stream.on('close', () => {
    t.assert.deepStrictEqual(syncCalls, [4, 6, 10])
    t.assert.deepStrictEqual(writeCalls, [0, 13])
    t.assert.equal(fs.readFileSync(dest, 'utf8'), '0123456789XYZEND')
    end()
  })
})

for (const withPriorInFlightFlush of [false, true]) {
  test(`kFlushSyncRetry with empty _writingBuf clears stale positions (priorInFlightFlush: ${withPriorInFlightFlush})`, (t, end) => {
    const writeCalls = []
    const syncCalls = []
    let failPending
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    fakeFs.write = function (fd, buf, ...args) {
      const cb = args.pop()
      const parsed = parseWriteArgs(buf, args)
      writeCalls.push(parsed.position)
      if (writeCalls.length === 1) {
        failPending = () => {
          const err = new Error('EAGAIN')
          err.code = 'EAGAIN'
          cb(err)
        }
        return
      }
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
      process.nextTick(cb, null, n)
    }

    fakeFs.writeSync = function (fd, buf, ...args) {
      const parsed = parseWriteArgs(buf, args)
      syncCalls.push(parsed.position)
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, minLength: 100, sync: false })

    stream.once('ready', () => {
      // Trigger a 0-byte flush() while _len === 0.
      stream.flush()
      if (withPriorInFlightFlush) {
        stream.write('q1') // 2 bytes
        stream.flushSync() // writes at 0, sets _nextPos = 2
      }
      failPending()
      t.assert.ok(stream._retryTimer !== null)

      // Takes over empty _writingBuf via kFlushSyncRetry.
      stream.write('q2') // 2 bytes
      stream.flushSync()
      t.assert.equal(stream._writingPos, null)
      t.assert.equal(stream._nextPos, null)

      stream.write('q3') // 2 bytes
      stream.flushSync()
      stream.end()
    })

    stream.on('close', () => {
      if (withPriorInFlightFlush) {
        t.assert.deepStrictEqual(syncCalls, [0, 2, 4])
        t.assert.equal(fs.readFileSync(dest, 'utf8'), 'q1q2q3')
      } else {
        t.assert.deepStrictEqual(syncCalls, [0, 2])
        t.assert.equal(fs.readFileSync(dest, 'utf8'), 'q2q3')
      }
      end()
    })
  })
}

for (const contentMode of ['utf8', 'buffer']) {
  const toData = (str) => contentMode === 'buffer' ? Buffer.from(str) : str

  test(`flushSync throwing EIO in write listener after prior in-flight flushSync preserves _writingPos (${contentMode})`, (t, end) => {
    const writeCalls = []
    const syncCalls = []
    let completePartial
    let syncCount = 0
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    fakeFs.write = function (fd, buf, ...args) {
      const cb = args.pop()
      const parsed = parseWriteArgs(buf, args)
      writeCalls.push(parsed.position)
      const asBuf = Buffer.isBuffer(buf)
        ? Buffer.from(buf.subarray(parsed.offset, parsed.offset + parsed.length))
        : Buffer.from(buf, parsed.encoding || 'utf8')
      if (writeCalls.length === 1) {
        completePartial = () => {
          const n = fs.writeSync(fd, asBuf, 0, 4, parsed.position)
          cb(null, n)
        }
        return
      }
      const n = fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
      process.nextTick(cb, null, n)
    }

    fakeFs.writeSync = function (fd, buf, ...args) {
      syncCount++
      const parsed = parseWriteArgs(buf, args)
      syncCalls.push(parsed.position)
      if (syncCount === 2) {
        const err = new Error('EIO')
        err.code = 'EIO'
        throw err
      }
      const asBuf = Buffer.isBuffer(buf)
        ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
        : Buffer.from(buf, parsed.encoding || 'utf8')
      return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: false, minLength: 0, sync: false, contentMode })

    stream.once('write', (n) => {
      t.assert.equal(n, 4)
      stream.write(toData('q2\n'))
      t.assert.throws(() => stream.flushSync(), /EIO/)
    })

    stream.once('ready', () => {
      stream.write(toData('in flight\n'))
      stream.write(toData('q1\n'))
      stream.flushSync() // writes at 10, reserves [0, 10)

      completePartial() // writes 'in f' at 0..4, listener flushSync throws EIO

      stream.write(toData('END\n'))
      stream.end()
    })

    stream.on('close', () => {
      // Async call 1: 'in flight\n' at 0 (writes 4)
      // Sync call 1: 'q1\n' at 10
      // Sync call 2: 'light\n' at 4 (throws EIO, restored to _writingBuf)
      // Async call 2: 'light\n' retried at 4 (NOT frozen 0!)
      // Async call 3: 'q2\n' (+ 'END\n') at 13
      t.assert.deepStrictEqual(syncCalls, [10, 4])
      t.assert.deepStrictEqual(writeCalls.slice(0, 3), [0, 4, 13])
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'in flight\nq1\nq2\nEND\n')
      end()
    })
  })
}

for (const sync of [true, false]) {
  test(`fstat is not called when append: true (sync: ${sync})`, (t, end) => {
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    fakeFs.fstat = () => {
      t.assert.fail('fs.fstat should not be called in append mode')
    }
    fakeFs.fstatSync = () => {
      t.assert.fail('fs.fstatSync should not be called in append mode')
    }

    const dest = file()
    const stream = new SonicBoom({ dest, append: true, sync, minLength: 0 })

    stream.write('ok\n')
    stream.end()

    stream.on('close', () => {
      t.assert.equal(fs.readFileSync(dest, 'utf8'), 'ok\n')
      end()
    })
  })
}

test('partial multi-byte utf8 Buffer restored by flushSync EIO is not corrupted by write()', (t, end) => {
  const syncCalls = []
  let call = 0
  const fakeFs = Object.create(fs)
  const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

  fakeFs.writeSync = function (fd, buf, ...args) {
    call++
    const parsed = parseWriteArgs(buf, args)
    syncCalls.push(parsed.position)
    const asBuf = Buffer.isBuffer(buf)
      ? buf.subarray(parsed.offset, parsed.offset + parsed.length)
      : Buffer.from(buf, parsed.encoding || 'utf8')
    if (call === 1) {
      // Split the 4-byte '🚀' (f0 9f 9a 80) after 2 bytes
      return fs.writeSync(fd, asBuf, 0, 2, parsed.position)
    }
    if (call === 2) {
      const err = new Error('EIO')
      err.code = 'EIO'
      throw err
    }
    return fs.writeSync(fd, asBuf, 0, asBuf.length, parsed.position)
  }

  const dest = file()
  const stream = new SonicBoom({ dest, append: false, minLength: 100, sync: false })

  stream.once('ready', () => {
    stream.write('🚀') // 4 bytes
    t.assert.throws(() => stream.flushSync(), /EIO/)
    // 2 bytes of '🚀' remain as a Buffer in _bufs[0]
    t.assert.equal(Buffer.isBuffer(stream._bufs[0]), true)
    t.assert.equal(stream._len, 2)

    // Subsequent write must NOT coerce Buffer + string (which produces U+FFFD)
    stream.write('X')
    t.assert.equal(stream._len, 3)

    stream.flushSync()
    t.assert.equal(stream._len, 0)
    stream.end()
  })

  stream.on('close', () => {
    const raw = fs.readFileSync(dest, 'utf8')
    t.assert.equal(raw, '🚀X')
    t.assert.equal(raw.includes('\uFFFD'), false)
    t.assert.equal(Buffer.byteLength(raw), 5)
    t.assert.deepStrictEqual(syncCalls, [0, 2, 2, 4])
    end()
  })
})

for (const contentMode of ['utf8', 'buffer']) {
  const toData = (str) => contentMode === 'buffer' ? Buffer.from(str) : str

  test(`flushSync does not resurrect buffer if retryEAGAIN calls destroy() (${contentMode})`, (t, end) => {
    const fakeFs = Object.create(fs)
    const SonicBoom = proxyquire('../', { 'node:fs': fakeFs })

    fakeFs.writeSync = function () {
      const err = new Error('EAGAIN')
      err.code = 'EAGAIN'
      throw err
    }

    const dest = file()
    const stream = new SonicBoom({
      dest,
      append: false,
      minLength: 100,
      sync: false,
      contentMode,
      retryEAGAIN: () => {
        stream.destroy()
        return false
      }
    })

    stream.once('ready', () => {
      stream.write(toData('hello'))
      t.assert.throws(() => stream.flushSync(), /EAGAIN/)
      t.assert.equal(stream.destroyed, true)
      t.assert.equal(stream._bufs.length, 0)
      t.assert.equal(stream._writingBuf.length, 0)
    })

    stream.on('close', () => {
      end()
    })
  })
}
