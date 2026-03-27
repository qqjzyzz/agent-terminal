import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openDatabase, type DB } from './database.js'
import { SqliteSessionStore } from './sqlite-store.js'

function tmpDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-test-'))
  return path.join(dir, 'test.db')
}

describe('SqliteSessionStore', () => {
  let db: DB
  let dbPath: string

  afterEach(() => {
    try { db?.close() } catch {}
    try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }) } catch {}
  })

  function makeStore() {
    dbPath = tmpDbPath()
    db = openDatabase(dbPath)
    return new SqliteSessionStore(db)
  }

  it('createSession and getSession', async () => {
    const store = makeStore()
    const session = await store.createSession('alice', 'test chat')

    expect(session.user_id).toBe('alice')
    expect(session.title).toBe('test chat')
    expect(session.message_source).toBe('memory')

    const fetched = store.getSession(session.session_id, 'alice')
    expect(fetched).toBeDefined()
    expect(fetched!.session_id).toBe(session.session_id)
  })

  it('createOcSession', async () => {
    const store = makeStore()
    const session = await store.createOcSession('bob', 'oc chat', 'oc-123')

    expect(session.session_id).toBe('oc-123')
    expect(session.message_source).toBe('opencode')
    expect(session.opencode_session_id).toBe('oc-123')
  })

  it('listSessions filters by user', async () => {
    const store = makeStore()
    await store.createSession('alice', 's1')
    await store.createSession('alice', 's2')
    await store.createSession('bob', 's3')

    const alice = store.listSessions('alice')
    expect(alice).toHaveLength(2)

    const bob = store.listSessions('bob')
    expect(bob).toHaveLength(1)
  })

  it('softDeleteSession', async () => {
    const store = makeStore()
    const session = await store.createSession('carol', 'to delete')

    const ok = store.softDeleteSession(session.session_id, 'carol')
    expect(ok).toBe(true)

    const fetched = store.getSession(session.session_id, 'carol')
    expect(fetched).toBeUndefined()

    const list = store.listSessions('carol')
    expect(list).toHaveLength(0)
  })

  it('softDeleteSession returns false for wrong user', async () => {
    const store = makeStore()
    const session = await store.createSession('dave', 'mine')

    const ok = store.softDeleteSession(session.session_id, 'eve')
    expect(ok).toBe(false)
  })

  it('appendMessage and getMessages', async () => {
    const store = makeStore()
    const session = await store.createSession('frank', 'chat')

    store.appendMessage(session.session_id, 'user', 'hello')
    store.appendMessage(session.session_id, 'assistant', 'hi there')

    const msgs = store.getMessages(session.session_id)
    expect(msgs).toHaveLength(2)
    expect(msgs[0].role).toBe('user')
    expect(msgs[0].content).toBe('hello')
    expect(msgs[1].role).toBe('assistant')
  })

  it('updateSessionTitle', async () => {
    const store = makeStore()
    const session = await store.createSession('title-user', 'old title')

    const ok = store.updateSessionTitle(session.session_id, 'title-user', 'new title')
    expect(ok).toBe(true)

    const fetched = store.getSession(session.session_id, 'title-user')
    expect(fetched!.title).toBe('new title')
  })

  it('updateSessionTitle returns false for wrong user', async () => {
    const store = makeStore()
    const session = await store.createSession('owner', 'my chat')

    const ok = store.updateSessionTitle(session.session_id, 'intruder', 'hacked')
    expect(ok).toBe(false)
  })

  it('updateSessionTitle returns false for deleted session', async () => {
    const store = makeStore()
    const session = await store.createSession('del-user', 'will delete')
    store.softDeleteSession(session.session_id, 'del-user')

    const ok = store.updateSessionTitle(session.session_id, 'del-user', 'too late')
    expect(ok).toBe(false)
  })

  it('setOpencodeSessionId', async () => {
    const store = makeStore()
    const session = await store.createSession('grace', 'chat')

    store.setOpencodeSessionId(session.session_id, 'grace', 'oc-999')

    const fetched = store.getSession(session.session_id, 'grace')
    expect(fetched!.opencode_session_id).toBe('oc-999')
  })

  it('isOpencodeMessages', async () => {
    const store = makeStore()
    const mem = await store.createSession('h1', 'mem')
    const oc = await store.createOcSession('h2', 'oc', 'oc-id')

    expect(store.isOpencodeMessages(mem)).toBe(false)
    expect(store.isOpencodeMessages(oc)).toBe(true)
  })

  it('hydrate is a no-op', async () => {
    const store = makeStore()
    await expect(store.hydrate()).resolves.toBeUndefined()
  })

  it('writes audit log on session create', async () => {
    const store = makeStore()
    await store.createSession('audit-user', 'test')

    const rows = db.prepare(
      "SELECT * FROM audit_log WHERE action = 'session.create'",
    ).all() as any[]
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id).toBe('audit-user')
  })
})
