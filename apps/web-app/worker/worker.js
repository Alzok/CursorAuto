require('dotenv').config();
const { Worker } = require('bullmq');
const { Pool } = require('pg');

const queueName = process.env.QUEUE_NAME || 'cursorauto-runs';
const CURSOR_API_BASE = process.env.CURSOR_API_BASE || 'https://api.cursor.com';

function buildRedisConnection() {
  if (process.env.REDIS_URL) {
    return { url: process.env.REDIS_URL };
  }
  const host = process.env.REDIS_HOST || '127.0.0.1';
  const port = Number(process.env.REDIS_PORT || '6379');
  const password = process.env.REDIS_PASSWORD || undefined;
  return { host, port, password };
}

function buildDbConfig() {
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL, max: 5 };
  }
  const host = process.env.POSTGRES_HOST || '127.0.0.1';
  const port = Number(process.env.POSTGRES_PORT || '5432');
  const user = process.env.POSTGRES_USER || 'app';
  const password = process.env.POSTGRES_PASSWORD || 'app';
  const database = process.env.POSTGRES_DB || 'cursorauto';
  return { host, port, user, password, database, max: 5 };
}

const pool = new Pool(buildDbConfig());

async function query(text, params) {
  return pool.query(text, params);
}

async function logRun(runId, level, message, metadata) {
  await query(
    'INSERT INTO run_logs (run_id, level, message, metadata) VALUES ($1,$2,$3,$4)',
    [runId, level, message, metadata || null]
  );
}

async function updateRun(runId, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClauses = keys.map((key, idx) => `${key}=$${idx + 2}`);
  const values = keys.map((key) => fields[key]);
  await query(`UPDATE runs SET ${setClauses.join(', ')}, updated_at=now() WHERE id=$1`, [runId, ...values]);
}

function buildPromptSchedule(prompts = []) {
  const schedule = [];
  for (const prompt of prompts) {
    const runs = prompt.infinite ? 1 : Math.max(1, Number(prompt.runCount || 1));
    for (let i = 0; i < runs; i += 1) {
      schedule.push(prompt);
    }
  }
  return schedule;
}

function composePromptText(prompt, globalContext, includeGlobalContext) {
  let text = includeGlobalContext && globalContext
    ? `General information : ${globalContext}\n\nIndication for the next action : ${prompt.text}`
    : `Indication for the next action : ${prompt.text}`;
  if (prompt.imageUrl) {
    text += `\n\nImage context: ${prompt.imageUrl}`;
  }
  return text;
}

async function cursorApiRequest(apiKey, path, { method = 'GET', body } = {}) {
  const url = new URL(path, CURSOR_API_BASE).toString();
  const headers = { Authorization: `Bearer ${apiKey}` };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = text; }
  if (!res.ok) {
    const err = new Error(`Cursor API error ${res.status}`);
    err.statusCode = res.status;
    err.response = parsed;
    throw err;
  }
  return parsed;
}

async function processRun(job) {
  const { runId, payload } = job.data;
  const runRes = await query('SELECT * FROM runs WHERE id=$1', [runId]);
  if (runRes.rowCount === 0) {
    return;
  }
  const run = runRes.rows[0];
  if (!payload?.cursorApiKey) {
    await updateRun(runId, { status: 'FAILED', error: 'Missing Cursor API key', finished_at: new Date() });
    await logRun(runId, 'error', 'Missing Cursor API key');
    return;
  }
  await updateRun(runId, { status: 'RUNNING', started_at: new Date() });
  await logRun(runId, 'info', 'Run started', { sequenceId: payload.sequenceId, cursorAgentId: payload.cursorAgentId });

  try {
    const schedule = buildPromptSchedule(payload.prompts || []);
    if (schedule.length === 0) {
      await logRun(runId, 'warn', 'No prompts in schedule; marking run as completed');
      await updateRun(runId, { status: 'COMPLETED', finished_at: new Date() });
      return;
    }
    let firstPrompt = true;
    for (const prompt of schedule) {
      const finalText = composePromptText(prompt, payload.globalContext, firstPrompt);
      firstPrompt = false;
      const attachments = prompt.imageUrl ? [{ type: 'image_url', image_url: { url: prompt.imageUrl } }] : undefined;
      const body = prompt.mode === 'code'
        ? { prompt: Object.assign({ text: finalText }, attachments ? { attachments } : {}) }
        : Object.assign({ message: finalText }, attachments ? { attachments } : {});
      try {
        await cursorApiRequest(payload.cursorApiKey, `/v0/agents/${payload.cursorAgentId}/followup`, { method: 'POST', body });
        await logRun(runId, 'info', 'Follow-up sent', { mode: prompt.mode || 'ask', textPreview: finalText.slice(0, 120) });
      } catch (err) {
        await logRun(runId, 'error', 'Follow-up failed', { status: err.statusCode, response: err.response });
        await updateRun(runId, { status: 'FAILED', error: 'Cursor follow-up failed', finished_at: new Date() });
        return;
      }
    }
    await updateRun(runId, { status: 'COMPLETED', finished_at: new Date() });
    await logRun(runId, 'info', 'Run completed');
  } catch (err) {
    await logRun(runId, 'error', 'Worker error', { message: err.message });
    await updateRun(runId, { status: 'FAILED', error: err.message, finished_at: new Date() });
    throw err;
  }
}

async function main() {
  const worker = new Worker(queueName, processRun, {
    connection: buildRedisConnection(),
    concurrency: Number(process.env.WORKER_CONCURRENCY || '2')
  });

  worker.on('completed', (job) => {
    console.log(`Run job ${job.id} completed`);
  });

  worker.on('failed', (job, err) => {
    console.error('Run job failed', job?.id, err);
  });

  const shutdownSignals = ['SIGINT', 'SIGTERM', 'SIGQUIT'];
  shutdownSignals.forEach((signal) => {
    process.on(signal, async () => {
      console.log(`Received ${signal}, shutting down worker`);
      await worker.close().catch(() => {});
      await pool.end().catch(() => {});
      process.exit(0);
    });
  });
}

main().catch(async (err) => {
  console.error('Worker fatal error', err);
  await pool.end().catch(() => {});
  process.exit(1);
});
