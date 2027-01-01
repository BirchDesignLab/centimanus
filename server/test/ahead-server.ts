// A server of its own for ahead-servers.test.ts: the inbox's own addresses over the rig, on the port and the data
// folder it is given. It says `ready` once it listens, and lives until it is ended. With `together` nothing of it can
// start, and each act waits for the clock's next twentieth of a second, so that two servers act in one moment. With
// `silent` an engine that is started names no run, and is waited for.

import { DesktopIndex } from '../src/desktop.ts'
import { createApp } from '../src/http.ts'
import { Store } from '../src/store.ts'
import { rig } from './ahead-rig.ts'

const [port, data] = [Number(process.argv[2]), process.argv[3] as string]
const { go, ahead, world } = rig({ after: () => {} }, { data, port, waitMs: 60_000 })
if (process.argv[4] === 'silent') world.start = 'silent'
if (process.argv[4] === 'together') {
  world.held = { a: 'somebody' }
  world.key = () => {
    for (const until = Math.ceil(Date.now() / 50) * 50; Date.now() < until; );
    return { ok: true }
  }
}
const app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: 'test-token-0123456789abcdefghij', webRoot: data, go, ahead })
app.server.listen(port, '127.0.0.1', () => console.log('ready'))
