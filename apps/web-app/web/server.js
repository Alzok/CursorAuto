const fastify = require('fastify')({ logger: true });

fastify.get('/health', async () => ({ status: 'ok', service: 'web' }));
fastify.get('/', async () => '<h1>CursorAuto Web</h1><p>Coming soon: Auth, Dashboard, Sequencer.</p>');

const port = process.env.PORT || 8080;
fastify.listen({ port, host: '0.0.0.0' })
  .then((addr) => fastify.log.info(`Web listening at ${addr}`))
  .catch((err) => { fastify.log.error(err); process.exit(1); });

