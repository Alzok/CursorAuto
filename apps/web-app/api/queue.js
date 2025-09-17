const { Queue } = require('bullmq');

function buildRedisConfig() {
  if (process.env.REDIS_URL) {
    return { connection: { url: process.env.REDIS_URL } };
  }
  const host = process.env.REDIS_HOST || '127.0.0.1';
  const port = Number(process.env.REDIS_PORT || '6379');
  const password = process.env.REDIS_PASSWORD || undefined;
  return { connection: { host, port, password } };
}

const queueName = process.env.QUEUE_NAME || 'cursorauto-runs';
const queue = new Queue(queueName, buildRedisConfig());

async function enqueueRun(runId, payload) {
  await queue.add('run-sequence', { runId, payload }, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 }
  });
}

async function shutdownQueue() {
  await queue.close();
}

module.exports = { queue, enqueueRun, shutdownQueue, queueName };
