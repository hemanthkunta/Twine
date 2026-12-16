import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { regionalReads } from './region-routing.mjs'

async function gateway(t, region) {
  const node = { region, seq: 9, reads: 0, ready: true, status: 200 }
  const server = createServer((req, res) => {
    if (req.url === '/api/ready') {
      res.end(JSON.stringify({ status: 'ready', database: node.ready ? 'connected' : 'disconnected' }))
    } else if (req.url === '/rehearsal/feed') {
      node.reads++
      if (node.redirect) res.setHeader('Location', node.redirect)
      res.writeHead(node.status).end(JSON.stringify({ region, seq: node.seq }))
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  node.stop = () => { server.close(); server.closeAllConnections() }
  t.after(() => { if (server.listening) node.stop() })
  node.origin = 'http://127.0.0.1:' + server.address().port
  return node
}

test('regional read routing, worker loss, residency and recovery', async t => {
  const home = await gateway(t, 'central-india')
  const backup = await gateway(t, 'south-india')
  const outside = await gateway(t, 'outside')
  const nodes = [home, backup, outside]
  const marks = new Map(nodes.map(n => [n.region, n.seq]))
  let now = 0
  const router = regionalReads(nodes, new Map([
    ['portable', { home: home.region, replicas: [backup.region] }],
    ['pinned', { home: home.region, replicas: [] }],
  ]), { clock: () => now })
  const read = (account = 'portable') => router.read(account, 9, marks)
  await assert.rejects(read(), /eligible/)
  await router.refresh()
  await assert.rejects(read('unknown'), /eligible/)
  assert.equal((await read()).region, home.region)
  home.status = 403
  await assert.rejects(read(), /eligible/)
  home.status = 302
  home.redirect = outside.origin + '/rehearsal/feed'
  await assert.rejects(read(), /eligible/)
  assert.equal(backup.reads, 0)
  home.status = 503
  assert.equal((await read()).region, backup.region)
  home.ready = false
  await router.refresh()
  await assert.rejects(read('pinned'), /eligible/)
  marks.set(backup.region, 8)
  await assert.rejects(read(), /eligible/)
  assert.equal(backup.reads, 1)
  marks.set(backup.region, 9)
  backup.seq = 8
  await assert.rejects(read(), /eligible/)
  backup.seq = 9
  home.ready = true
  home.status = 200
  await router.refresh()
  assert.equal((await read()).region, home.region)
  home.stop()
  assert.equal((await read()).region, backup.region)
  now += 5000
  await assert.rejects(read(), /eligible/)
  await router.refresh()
  assert.equal((await read()).region, backup.region)
  assert.equal(outside.reads, 0)
  assert.match(router.metrics(), /blocked_total 8\n/)
  assert.match(router.metrics(), /reads_total\{region="south-india"\} 3/)
  assert.doesNotMatch(router.metrics(), /portable|pinned/)
})
