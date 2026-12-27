import assert from 'node:assert/strict'
import { it } from 'node:test'
import { Messages, readErrorCode, readOpening } from '../src/protocol.ts'

function message(type: string, body: string): Buffer {
  const head = Buffer.alloc(5)
  head.write(type)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, Buffer.from(body, 'latin1')])
}

it('reads the same messages in pieces of any size', () => {
  const stream = Buffer.concat([
    message('D', 'x'.repeat(300)),
    message('C', 'BEGIN\0'),
    message('D', ''),
    message('Z', 'T'),
    message('C', 'COMMIT\0'),
  ])
  for (let size = 1; size <= stream.length; size++) {
    const seen: string[] = []
    const messages = new Messages('CZ', (type, body) => seen.push(type + body.toString()))
    for (let at = 0; at < stream.length; at += size) {
      // Drivers use the same memory again.
      const piece = Buffer.from(stream.subarray(at, at + size))
      messages.feed(piece)
      piece.fill(255)
    }
    assert.deepEqual(seen, ['CBEGIN\0', 'ZT', 'CCOMMIT\0'], `pieces of ${size}`)
  }
})

it('knows a connection to PostgreSQL by its first bytes', () => {
  const opening = (code: number) => {
    const chunk = Buffer.alloc(8)
    chunk.writeInt32BE(8)
    chunk.writeInt32BE(code, 4)
    return readOpening(chunk)
  }
  assert.equal(opening(196608), 'postgres')
  assert.equal(opening(196610), 'postgres')
  assert.equal(opening(80877103), 'negotiating')
  assert.equal(readOpening(Buffer.from('GET / HTTP/1.1\r\n')), 'other')
  assert.equal(readOpening(Buffer.from('a')), 'other')
})

it('reads the code of an error, and nothing else of it', () => {
  const body = 'SERROR\0VERROR\0C23505\0MCustomer 1 exists\0\0'
  assert.equal(readErrorCode(Buffer.from(body)), '23505')
  assert.equal(readErrorCode(Buffer.from('broken')), 'unknown')
})
