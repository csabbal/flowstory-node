# @flowstory/node

Records the method calls of a Node.js application in a readable log. With one flag, the log also contains who called
whom, with which input and output, and how long it took. A request can be followed from one application to the next.

The package only records and reads back. It works with any database, ORM or message library. Node.js 20 or newer.

## Installation

```
npm install https://github.com/csabbal/flowstory-node/releases/download/v0.1.1/flowstory-node-0.1.1.tgz
```

## New version

Raise the version in `package.json` and in the address above, commit and push, then

```bash
npm run package
gh release create v<version> flowstory-node-<version>.tgz
```

Never replace the file of a release: the lock files of the applications contain its checksum.

## Setup

```ts
import { flowStoryMiddleware, initFlowStory } from '@flowstory/node'

initFlowStory({
    app: 'shop-api',                                  // the only required option
    description: 'Web shop with orders and products',
    version: '1.4.0',
    capabilities: {
        orders: 'placing and following orders',
        catalog: 'products and categories',
    },
})

app.use(express.json())
app.use(flowStoryMiddleware)                          // after the body is read, before the routes
```

Call `initFlowStory` after `.env` is loaded. Before the application stops, `await closeFlowStory()` writes the last lines.

Every answer has the header `FlowStory-Request-Id`. Copy it from the developer tools of the browser to find the request in
the log, or send your own.

## Classes and methods

```ts
import { component, info, loggedMethod } from '@flowstory/node'

@component({ name: 'OrderService', capability: 'orders', description: 'Creates and changes orders' })
class OrderService {
    @loggedMethod('saves a new order')
    async create(order: Order) {
        info('stock is low')
        return this.orderRepository.insert(order)
    }
}
```

```
2026-12-20T10:15:02.123Z info (a1b2c3d4e5f6): [OrderService] [create] starts - saves a new order
2026-12-20T10:15:02.125Z info (a1b2c3d4e5f6): [OrderService] [create] note - stock is low
```

With the flow on, a line `[OrderService] [create] finished - 12ms` (or `failed`) follows, and each line ends with its data as JSON.

- The decorators need `experimentalDecorators` in `tsconfig.json`. `@component` alone logs nothing.
- The layer comes from the end of the name: `...Controller` is `application`, `...Service` `domain`, `...Repository` and `...Client`
  `infrastructure`. `layer: FlowLayer.Domain` in `@component` changes it.
- `@loggedMethod('[OrderService] create')` works without `@component`.
- Results, promises and errors are not changed.

For a plain function:

```ts
const createOrder = traced('OrderService.create', async (order: Order) => { ... })
```

## Repositories and base classes

`resource` says what a class reads and writes. A subclass takes over what it does not set itself, so a shared base class
needs it only once:

```ts
@component({
    name: 'Repository',
    resource: self => ({ kind: 'database', name: self.databaseName, table: self.tableName }),
})
class Repository {
    @loggedMethod('finds documents')
    async find(filter: object) { ... }
}

@component({ name: 'ProductRepository', capability: 'catalog' })
class ProductRepository extends Repository { ... }    // logged as [ProductRepository] [find]
```

## Databases and folders that are opened

```ts
import { loggedInit, resourcesHandler } from '@flowstory/node'

class App {
    @loggedInit('database', self => self.databaseName)
    async connectToDatabase() { ... }
}

app.get('/flowstory/resources', requireLogin, resourcesHandler)      // optional
```

These lines and the line about the application itself are the init log. They have an ID of their own (`init-...`), which is also
in the first line of every request. Arguments and error messages are not logged here. `getResources()` gives the list in code.

## Uploads

Some middleware loses the running request, for example multer before 2.5. Wrap it:

```ts
app.post('/files', keepContext(upload.single('file')), controller.upload)
```

## Calls to your other applications

```ts
const client = connectAxios(axios.create({ baseURL: process.env.FILES_API_URL }))
```

This sends the IDs and records the call. Connect only clients that call your own applications, so that no IDs reach strangers.
Calls made with `fetch` are not recorded and carry no IDs; the other application then starts a new request ID.

## Messages and jobs

```ts
// sending
await producer.send({ topic: 'image.uploaded', messages: [{ value, headers: flowHeaders() }] })

// receiving
eachMessage: ({ topic, message }) =>
    startFlow({ type: 'kafka', name: topic, headers: message.headers }, () => imageService.process(message))

// a timed job
startFlow({ type: 'job', name: 'cleanup' }, () => cleanupService.run())
```

When a message has no headers, as in Socket.IO, put `flowHeaders()` into the message itself.

## Settings

| Option | Environment | Default |
|---|---|---|
| `logDir` | | `./logs` |
| `level` | `LOG_LEVEL` | `info` |
| `flow` | `FLOWSTORY_ENABLED=true` | `false` |
| `maxLength` of each input and output | `FLOWSTORY_MAX_LENGTH` | `300` (`0`: no limit) |
| `maskKeys` | | `[]` |
| `console` | | `true` |

Values are masked when their key contains password, secret, token, authorization, cookie, apikey or one of `maskKeys`. Bearer
values, JWTs and logins in URLs are masked in every text. **Names, emails and other personal data are not recognised: add their
keys to `maskKeys`.** The flow is meant for development and test, because the log then contains inputs and outputs.

There is one log per day and one for errors. They are zipped, and deleted after 30 days.

## Reading the log

```ts
const requests = await listRequests({ since: new Date(Date.now() - 60_000) })
const entries = await getRequestLog('a1b2c3d4e5f6')
const init = await getInitLog('a1b2c3d4e5f6')         // the start of the application that handled it
```

> **The package opens no endpoint.** If you make one that returns logs or resources, protect it with the login of your
> application: it returns logged data.
