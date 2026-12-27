/**
 * Reads the messages of the PostgreSQL protocol from the pieces that go through a socket. Only the
 * types in `wanted` are kept, and the others, such as passwords and rows, are skipped unread.
 * https://www.postgresql.org/docs/current/protocol-message-formats.html
 */
export class Messages {
  #rest: Buffer = Buffer.alloc(0)
  #skip = 0
  readonly #wanted: Set<number>
  readonly #see: (type: string, body: Buffer) => void

  constructor(wanted: string, see: (type: string, body: Buffer) => void) {
    this.#wanted = new Set(Buffer.from(wanted))
    this.#see = see
  }

  feed(chunk: Buffer): void {
    if (this.#skip >= chunk.length) {
      this.#skip -= chunk.length
      return
    }
    let data = this.#skip ? chunk.subarray(this.#skip) : chunk
    this.#skip = 0
    if (this.#rest.length) data = Buffer.concat([this.#rest, data])
    let at = 0
    while (data.length - at >= 5) {
      const end = at + 1 + data.readInt32BE(at + 1)
      if (this.#wanted.has(data[at]!)) {
        if (end > data.length) break
        this.#see(String.fromCharCode(data[at]!), data.subarray(at + 5, end))
      } else if (end > data.length) {
        this.#skip = end - data.length
        at = data.length
        break
      }
      at = end
    }
    // A copy, because the driver can use its memory again.
    this.#rest = Buffer.from(data.subarray(at))
  }
}

const SSL_REQUEST = 80877103
const GSS_REQUEST = 80877104

/** What the first thing that a client writes says about the connection. */
export function readOpening(chunk: Buffer): 'postgres' | 'negotiating' | 'other' {
  if (chunk.length < 8 || chunk.readInt32BE(0) > 10_000) return 'other'
  const code = chunk.readInt32BE(4)
  if (code === SSL_REQUEST || code === GSS_REQUEST) return 'negotiating'
  // Version 3 of the protocol, which is the only one since 2003.
  return code >>> 16 === 3 ? 'postgres' : 'other'
}

/** The texts at the beginning of a message, which end with a zero. */
export function readTexts(body: Buffer, count: number): string[] {
  const texts: string[] = []
  let at = 0
  while (texts.length < count) {
    const end = body.indexOf(0, at)
    if (end < 0) break
    texts.push(body.toString('utf8', at, end))
    at = end + 1
  }
  return texts
}

/** The five characters that say which error it is, such as 23505. */
export function readErrorCode(body: Buffer): string {
  let at = 0
  while (at < body.length && body[at] !== 0) {
    const end = body.indexOf(0, at)
    if (end < 0) break
    if (body[at] === 67 /* C */) return body.toString('latin1', at + 1, end)
    at = end + 1
  }
  return 'unknown'
}
