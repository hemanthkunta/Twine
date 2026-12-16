// Local rehearsal only. The caller supplies trusted account policy and a
// replication watermark. Readiness alone never authorizes a replica or writer.
export function regionalReads(nodes, policies, { timeout = 1500, ttl = 5000, clock = Date.now } = {}) {
  const routes = new Map()
  for (const { region, origin } of nodes) {
    const url = new URL(origin)
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(region) || routes.has(region) ||
        url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
        !url.port || [...routes.values()].some(n => n.origin === origin)) throw Error('Invalid rehearsal gateway')
    routes.set(region, { origin, healthy: false, reads: 0 })
  }
  const accounts = new Map()
  for (const [account, { home, replicas }] of policies) {
    const allowed = [home, ...replicas]
    if (new Set(allowed).size !== allowed.length || allowed.some(id => !routes.has(id)))
      throw Error('Invalid residency policy')
    accounts.set(account, allowed)
  }
  let generation = 0
  let blocked = 0
  async function refresh() {
    const round = ++generation
    await Promise.all([...routes.values()].map(async node => {
      const started = clock()
      let healthy = false
      try {
        const response = await fetch(node.origin + '/api/ready', {
          signal: AbortSignal.timeout(timeout), redirect: 'error', cache: 'no-store',
        })
        const data = await response.json()
        healthy = response.status === 200 && data.status === 'ready' && data.database === 'connected'
      } catch { /* unreachable or invalid response */ }
      if (round === generation) Object.assign(node, { checked: started, healthy })
    }))
  }
  function ready(node) {
    const age = clock() - node.checked
    return node.healthy && age >= 0 && age < ttl
  }
  async function read(account, requiredSeq, watermarks, signal) {
    if (!Number.isSafeInteger(requiredSeq) || requiredSeq < 0) throw Error('Invalid sequence')
    for (const region of accounts.get(account) ?? []) {
      signal?.throwIfAborted()
      const node = routes.get(region)
      const seq = watermarks.get(region)
      if (!ready(node) || !Number.isSafeInteger(seq) || seq < requiredSeq) continue
      const deadline = AbortSignal.timeout(timeout)
      try {
        const response = await fetch(node.origin + '/rehearsal/feed', {
          redirect: 'manual', signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
        })
        if (response.status >= 500) {
          await response.body?.cancel()
          continue
        }
        if (response.status !== 200) {
          await response.body?.cancel()
          break
        }
        const result = await response.json()
        if (result.region !== region || !Number.isSafeInteger(result.seq) || result.seq < requiredSeq) continue
        node.reads++
        return result
      } catch {
        signal?.throwIfAborted()
      }
    }
    blocked++
    throw Error('No eligible read gateway')
  }
  function metrics() {
    const lines = ['twine_rehearsal_blocked_total ' + blocked]
    for (const [region, node] of routes) {
      const label = '{region="' + region + '"} '
      lines.push('twine_rehearsal_ready' + label + Number(ready(node)),
        'twine_rehearsal_reads_total' + label + node.reads)
    }
    return lines.join('\n') + '\n'
  }
  return { read, refresh, metrics }
}
