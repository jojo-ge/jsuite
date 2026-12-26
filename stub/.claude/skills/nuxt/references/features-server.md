---
name: server-routes
description: API routes, server middleware, and Nitro server engine in Nuxt
---

# Server Routes

Nuxt includes Nitro server engine for building full-stack applications with API routes and server middleware.

## API Routes

```ts
// server/api/hello.ts
export default defineEventHandler((event) => {
  return { message: 'Hello World' }
})
```

### HTTP Methods

```ts
// server/api/users.get.ts - GET /api/users
export default defineEventHandler(() => getUsers())

// server/api/users.post.ts - POST /api/users
export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  return createUser(body)
})

// server/api/users/[id].put.ts - PUT /api/users/:id
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody(event)
  return updateUser(id, body)
})

// server/api/users/[id].delete.ts - DELETE /api/users/:id
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  return deleteUser(id)
})
```

### Route Parameters and Query

```ts
// server/api/posts/[id].ts
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  return getPost(id)
})

// server/api/search.ts — GET /api/search?q=nuxt&page=1
export default defineEventHandler((event) => {
  const query = getQuery(event)
  return search(query.q, Number(query.page))
})
```

### Headers and Cookies

```ts
export default defineEventHandler((event) => {
  const auth = getHeader(event, 'authorization')
  const token = getCookie(event, 'token')

  setHeader(event, 'X-Custom-Header', 'value')
  setCookie(event, 'token', 'new-token', {
    httpOnly: true,
    secure: true,
    maxAge: 60 * 60 * 24,
  })

  return { authenticated: !!token }
})
```

## Server Middleware

Runs on every request before routes:

```ts
// server/middleware/auth.ts
export default defineEventHandler((event) => {
  const token = getCookie(event, 'token')
  event.context.user = token ? verifyToken(token) : null
})
```

## Error Handling

```ts
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const user = findUser(id)

  if (!user) {
    throw createError({
      statusCode: 404,
      statusMessage: 'User not found',
    })
  }

  return user
})
```

## Server Plugins

Run once when server starts:

```ts
// server/plugins/db.ts
export default defineNitroPlugin((nitroApp) => {
  const db = createDbConnection()
  nitroApp.hooks.hook('request', (event) => {
    event.context.db = db
  })
})
```

## Server Storage

Key-value storage with multiple drivers:

```ts
export default defineEventHandler(async (event) => {
  const storage = useStorage()
  await storage.setItem('key', { data: 'value' })
  return await storage.getItem('key')
})
```

<!--
Source references:
- https://nuxt.com/docs/guide/directory-structure/server
- https://nitro.build/guide/routing
-->
