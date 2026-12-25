import { createService } from './src/foundation/service.js';
import { routes } from './src/routes.js';

const port = Number(process.env.PORT ?? 3000);
const server = createService({ routes }).listen(port, process.env.HOST ?? '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
