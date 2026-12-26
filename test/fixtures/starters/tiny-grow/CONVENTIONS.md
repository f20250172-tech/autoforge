- server.js, src/app.js and everything in lib/ exist already. Never plan or write them.
- src/features/NN-name.js exports const feature = { migrations: [SQL], routes({ router, db, now }, env) { } }.
- router.get(path, handler), router.post(path, handler); handler({ params, body }) returns an object or a list.
  throw new HttpError(404, 'message') from ../../lib/service.js refuses.
- Tests: startTestService(createApp) from ../lib/testing.js gives site.request(method, path, { body }) and site.close.
