// A server of its own for ahead-servers.test.ts: the inbox's own addresses over the rig, on the port and the data
// folder it is given. It says `ready` once it listens, and lives until it is ended.

import { DesktopIndex } from '../src/desktop.ts'
import { createApp } from '../src/http.ts'
import { Store } from '../src/store.ts'
import { rig } from './ahead-rig.ts'

const [port, data] = [Number(process.argv[2]), process.argv[3] as string]
const { go, ahead } = rig({ after: () => {} }, { data, port })
const app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: 'test-token-0123456789abcdefghij', webRoot: data, go, ahead })
app.server.listen(port, '127.0.0.1', () => console.log('ready'))
