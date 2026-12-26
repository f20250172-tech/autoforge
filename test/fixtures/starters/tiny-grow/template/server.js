import { createApp } from './src/app.js';

const app = await createApp({ dataDir: process.env.DATA_DIR ?? './data', env: process.env });
const server = app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
