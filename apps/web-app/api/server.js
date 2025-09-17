require('dotenv').config();
const fastify = require('fastify')({ logger: true });
const argon2 = require('argon2');
const config = require('./config');
const { query, withTransaction, shutdown } = require('./db');
const {
  createTokenPair,
  encodeToken,
  decodeToken,
  hashToken,
  verifyToken
} = require('./tokens');
const { enqueueRun, shutdownQueue } = require('./queue');

const CURSOR_API_BASE = process.env.CURSOR_API_BASE || 'https://api.cursor.com';

fastify.register(require('@fastify/sensible'));
fastify.register(require('@fastify/jwt'), {
  secret: config.jwtSecret,
  sign: { expiresIn: config.jwtAccessTokenExpiresIn }
});

fastify.decorate('authenticate', async function authenticate(request, reply) {
  try {
    await request.jwtVerify();
  } catch (err) {
    reply.unauthorized('Invalid or expired token');
  }
});

function mapUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isVerified: row.is_verified,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapSequence(row, prompts) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    globalContext: row.global_context,
    targetRepo: row.target_repo,
    targetRef: row.target_ref,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    prompts: prompts
      .filter((p) => p.sequence_id === row.id)
      .sort((a, b) => a.position - b.position)
      .map((p) => ({
        id: p.id,
        position: p.position,
        text: p.text,
        mode: p.mode,
        runCount: p.run_count,
        infinite: p.infinite,
        imageUrl: p.image_url,
        createdAt: p.created_at
      }))
  };
}

function mapRun(row, { includeSecrets = false } = {}) {
  const payload = row.payload ? { ...row.payload } : {};
  if (!includeSecrets && payload && payload.cursorApiKey) {
    payload.cursorApiKey = '***';
  }
  return {
    id: row.id,
    sequenceId: row.sequence_id,
    userId: row.user_id,
    cursorAgentId: row.cursor_agent_id,
    status: row.status,
    cursorRunId: row.cursor_run_id,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    payload
  };
}

async function issueTokens(userId) {
  const accessToken = fastify.jwt.sign({ sub: userId, type: 'access' });
  const pair = createTokenPair();
  const tokenHash = await hashToken(pair.token);
  const expiresAt = new Date(Date.now() + config.refreshTokenTtlMs);
  await query(
    'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES ($1,$2,$3,$4)',
    [pair.id, userId, tokenHash, expiresAt]
  );
  return {
    accessToken,
    refreshToken: encodeToken(pair),
    refreshTokenExpiresAt: expiresAt.toISOString()
  };
}

async function createVerificationToken(userId) {
  await query('DELETE FROM verification_tokens WHERE user_id=$1', [userId]);
  const pair = createTokenPair();
  const tokenHash = await hashToken(pair.token);
  const expiresAt = new Date(Date.now() + config.verificationTokenTtlMs);
  await query(
    'INSERT INTO verification_tokens (id, user_id, token_hash, expires_at) VALUES ($1,$2,$3,$4)',
    [pair.id, userId, tokenHash, expiresAt]
  );
  return encodeToken(pair);
}

async function createPasswordReset(userId) {
  await query('DELETE FROM password_resets WHERE user_id=$1', [userId]);
  const pair = createTokenPair();
  const tokenHash = await hashToken(pair.token);
  const expiresAt = new Date(Date.now() + config.resetTokenTtlMs);
  await query(
    'INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES ($1,$2,$3,$4)',
    [pair.id, userId, tokenHash, expiresAt]
  );
  return encodeToken(pair);
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function validatePassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

async function fetchSequence(rowId, userId) {
  const res = await query('SELECT * FROM sequences WHERE id=$1 AND user_id=$2', [rowId, userId]);
  if (res.rowCount === 0) return null;
  const prompts = await query('SELECT * FROM sequence_prompts WHERE sequence_id=$1 ORDER BY position', [rowId]);
  return mapSequence(res.rows[0], prompts.rows);
}

async function cursorApiRequest(apiKey, path, { method = 'GET', body, signal } = {}) {
  const url = new URL(path, CURSOR_API_BASE).toString();
  const headers = { Authorization: `Bearer ${apiKey}` };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const err = new Error(`Cursor API error ${res.status}`);
    err.statusCode = res.status;
    err.response = parsed;
    throw err;
  }
  return parsed;
}

fastify.get('/health', async () => ({ status: 'ok', service: 'api' }));

/** AUTH ROUTES **/
fastify.post('/auth/signup', {
  schema: {
    body: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', minLength: 3, maxLength: 320 },
        password: { type: 'string', minLength: 8, maxLength: 128 },
        name: { type: 'string', maxLength: 120 }
      }
    }
  }
}, async (request, reply) => {
  const email = normalizeEmail(request.body.email);
  const { password, name } = request.body;
  if (!email || !email.includes('@')) {
    return reply.badRequest('Invalid email');
  }
  if (!validatePassword(password)) {
    return reply.badRequest('Password must be between 8 and 128 characters');
  }
  const existing = await query('SELECT id FROM users WHERE email=$1', [email]);
  if (existing.rowCount > 0) {
    return reply.conflict('Email already registered');
  }
  const passwordHash = await argon2.hash(password);
  const insert = await query(
    'INSERT INTO users (email, password_hash, name) VALUES ($1,$2,$3) RETURNING *',
    [email, passwordHash, name || null]
  );
  const user = insert.rows[0];
  const tokens = await issueTokens(user.id);
  let verificationToken;
  try {
    verificationToken = await createVerificationToken(user.id);
  } catch (err) {
    request.log.error({ err }, 'Failed to create verification token');
  }
  const response = {
    user: mapUser(user),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt
  };
  if (verificationToken && config.exposeDevTokens) {
    response.verificationToken = verificationToken;
  }
  reply.code(201).send(response);
});

fastify.post('/auth/login', {
  schema: {
    body: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string' },
        password: { type: 'string' }
      }
    }
  }
}, async (request, reply) => {
  const email = normalizeEmail(request.body.email);
  const { password } = request.body;
  const result = await query('SELECT * FROM users WHERE email=$1', [email]);
  if (result.rowCount === 0) {
    return reply.unauthorized('Invalid credentials');
  }
  const user = result.rows[0];
  const valid = await argon2.verify(user.password_hash, password).catch(() => false);
  if (!valid) {
    return reply.unauthorized('Invalid credentials');
  }
  const tokens = await issueTokens(user.id);
  reply.send({
    user: mapUser(user),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt
  });
});

fastify.post('/auth/refresh', {
  schema: {
    body: {
      type: 'object',
      required: ['refreshToken'],
      properties: {
        refreshToken: { type: 'string' }
      }
    }
  }
}, async (request, reply) => {
  const parsed = decodeToken(request.body.refreshToken);
  if (!parsed) {
    return reply.unauthorized('Invalid refresh token');
  }
  const res = await query('SELECT * FROM refresh_tokens WHERE id=$1', [parsed.id]);
  if (res.rowCount === 0) {
    return reply.unauthorized('Refresh token not found');
  }
  const tokenRow = res.rows[0];
  const expired = new Date(tokenRow.expires_at) <= new Date();
  const match = await verifyToken(tokenRow.token_hash, parsed.token);
  await query('DELETE FROM refresh_tokens WHERE id=$1', [parsed.id]);
  if (!match || expired) {
    return reply.unauthorized('Refresh token expired');
  }
  const tokens = await issueTokens(tokenRow.user_id);
  reply.send(tokens);
});

fastify.post('/auth/logout', {
  schema: {
    body: {
      type: 'object',
      required: ['refreshToken'],
      properties: {
        refreshToken: { type: 'string' }
      }
    }
  }
}, async (request, reply) => {
  const parsed = decodeToken(request.body.refreshToken);
  if (parsed) {
    await query('DELETE FROM refresh_tokens WHERE id=$1', [parsed.id]);
  }
  reply.code(204).send();
});

fastify.post('/auth/verify', {
  schema: {
    body: {
      type: 'object',
      required: ['token'],
      properties: {
        token: { type: 'string' }
      }
    }
  }
}, async (request, reply) => {
  const parsed = decodeToken(request.body.token);
  if (!parsed) return reply.badRequest('Invalid token');
  const res = await query('SELECT * FROM verification_tokens WHERE id=$1', [parsed.id]);
  if (res.rowCount === 0) return reply.badRequest('Token not found');
  const row = res.rows[0];
  if (row.used_at) return reply.badRequest('Token already used');
  if (new Date(row.expires_at) <= new Date()) {
    await query('DELETE FROM verification_tokens WHERE id=$1', [parsed.id]);
    return reply.badRequest('Token expired');
  }
  const ok = await verifyToken(row.token_hash, parsed.token);
  if (!ok) return reply.badRequest('Invalid token');
  await query('UPDATE users SET is_verified=true WHERE id=$1', [row.user_id]);
  await query('UPDATE verification_tokens SET used_at=now() WHERE id=$1', [parsed.id]);
  const userRes = await query('SELECT * FROM users WHERE id=$1', [row.user_id]);
  reply.send({ user: mapUser(userRes.rows[0]) });
});

fastify.post('/auth/request-reset', {
  schema: {
    body: {
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string' }
      }
    }
  }
}, async (request, reply) => {
  const email = normalizeEmail(request.body.email);
  const res = await query('SELECT id FROM users WHERE email=$1', [email]);
  let resetToken;
  if (res.rowCount > 0) {
    try {
      resetToken = await createPasswordReset(res.rows[0].id);
    } catch (err) {
      request.log.error({ err }, 'Failed to create password reset token');
    }
  }
  const response = { requested: true };
  if (resetToken && config.exposeDevTokens) {
    response.resetToken = resetToken;
  }
  reply.code(202).send(response);
});

fastify.post('/auth/reset', {
  schema: {
    body: {
      type: 'object',
      required: ['token', 'password'],
      properties: {
        token: { type: 'string' },
        password: { type: 'string', minLength: 8, maxLength: 128 }
      }
    }
  }
}, async (request, reply) => {
  const { token, password } = request.body;
  if (!validatePassword(password)) {
    return reply.badRequest('Password must be between 8 and 128 characters');
  }
  const parsed = decodeToken(token);
  if (!parsed) return reply.badRequest('Invalid token');
  const res = await query('SELECT * FROM password_resets WHERE id=$1', [parsed.id]);
  if (res.rowCount === 0) return reply.badRequest('Token not found');
  const row = res.rows[0];
  if (row.used_at) return reply.badRequest('Token already used');
  if (new Date(row.expires_at) <= new Date()) {
    await query('DELETE FROM password_resets WHERE id=$1', [parsed.id]);
    return reply.badRequest('Token expired');
  }
  const ok = await verifyToken(row.token_hash, parsed.token);
  if (!ok) return reply.badRequest('Invalid token');
  const passwordHash = await argon2.hash(password);
  await query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash, row.user_id]);
  await query('UPDATE password_resets SET used_at=now() WHERE id=$1', [parsed.id]);
  await query('DELETE FROM refresh_tokens WHERE user_id=$1', [row.user_id]);
  reply.send({ reset: true });
});

fastify.get('/auth/me', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const res = await query('SELECT * FROM users WHERE id=$1', [userId]);
  if (res.rowCount === 0) return reply.notFound('User not found');
  reply.send({ user: mapUser(res.rows[0]) });
});

/** SEQUENCES **/
const sequenceSchema = {
  type: 'object',
  required: ['name', 'prompts'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 160 },
    description: { type: 'string', maxLength: 4000 },
    globalContext: { type: 'string' },
    targetRepo: { type: 'string' },
    targetRef: { type: 'string' },
    model: { type: 'string' },
    prompts: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['text'],
        properties: {
          text: { type: 'string', minLength: 1 },
          mode: { type: 'string', enum: ['ask', 'code'] },
          runCount: { type: 'integer', minimum: 1, maximum: 99 },
          infinite: { type: 'boolean' },
          imageUrl: { type: 'string' }
        }
      }
    }
  }
};

fastify.get('/sequences', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const seqRes = await query('SELECT * FROM sequences WHERE user_id=$1 ORDER BY created_at DESC', [userId]);
  if (seqRes.rowCount === 0) return reply.send({ sequences: [] });
  const ids = seqRes.rows.map((row) => row.id);
  const promptsRes = await query('SELECT * FROM sequence_prompts WHERE sequence_id = ANY($1::uuid[])', [ids]);
  const sequences = seqRes.rows.map((row) => mapSequence(row, promptsRes.rows));
  reply.send({ sequences });
});

fastify.get('/sequences/:id', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const sequence = await fetchSequence(request.params.id, userId);
  if (!sequence) return reply.notFound('Sequence not found');
  reply.send({ sequence });
});

fastify.post('/sequences', {
  preHandler: [fastify.authenticate],
  schema: { body: sequenceSchema }
}, async (request, reply) => {
  const userId = request.user.sub;
  const body = request.body;
  const prompts = body.prompts || [];
  const sequence = await withTransaction(async (client) => {
    const insert = await client.query(
      `INSERT INTO sequences (user_id,name,description,global_context,target_repo,target_ref,model)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        userId,
        body.name,
        body.description || null,
        body.globalContext || null,
        body.targetRepo || null,
        body.targetRef || null,
        body.model || null
      ]
    );
    const seqRow = insert.rows[0];
    let position = 0;
    for (const prompt of prompts) {
      position += 1;
      await client.query(
        `INSERT INTO sequence_prompts (sequence_id, position, text, mode, run_count, infinite, image_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7)` ,
        [
          seqRow.id,
          position,
          prompt.text,
          (prompt.mode === 'code' ? 'code' : 'ask'),
          prompt.runCount || 1,
          !!prompt.infinite,
          prompt.imageUrl || null
        ]
      );
    }
    const promptsRes = await client.query('SELECT * FROM sequence_prompts WHERE sequence_id=$1 ORDER BY position', [seqRow.id]);
    return mapSequence(seqRow, promptsRes.rows);
  });
  reply.code(201).send({ sequence });
});

fastify.put('/sequences/:id', {
  preHandler: [fastify.authenticate],
  schema: { body: sequenceSchema }
}, async (request, reply) => {
  const userId = request.user.sub;
  const seqId = request.params.id;
  const existing = await query('SELECT * FROM sequences WHERE id=$1 AND user_id=$2', [seqId, userId]);
  if (existing.rowCount === 0) return reply.notFound('Sequence not found');
  const body = request.body;
  const prompts = body.prompts || [];
  const sequence = await withTransaction(async (client) => {
    await client.query(
      `UPDATE sequences SET name=$1, description=$2, global_context=$3, target_repo=$4, target_ref=$5, model=$6 WHERE id=$7`,
      [
        body.name,
        body.description || null,
        body.globalContext || null,
        body.targetRepo || null,
        body.targetRef || null,
        body.model || null,
        seqId
      ]
    );
    await client.query('DELETE FROM sequence_prompts WHERE sequence_id=$1', [seqId]);
    let position = 0;
    for (const prompt of prompts) {
      position += 1;
      await client.query(
        `INSERT INTO sequence_prompts (sequence_id, position, text, mode, run_count, infinite, image_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7)` ,
        [
          seqId,
          position,
          prompt.text,
          (prompt.mode === 'code' ? 'code' : 'ask'),
          prompt.runCount || 1,
          !!prompt.infinite,
          prompt.imageUrl || null
        ]
      );
    }
    const seqRes = await client.query('SELECT * FROM sequences WHERE id=$1', [seqId]);
    const promptsRes = await client.query('SELECT * FROM sequence_prompts WHERE sequence_id=$1 ORDER BY position', [seqId]);
    return mapSequence(seqRes.rows[0], promptsRes.rows);
  });
  reply.send({ sequence });
});

fastify.delete('/sequences/:id', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const seqId = request.params.id;
  const res = await query('DELETE FROM sequences WHERE id=$1 AND user_id=$2', [seqId, userId]);
  if (res.rowCount === 0) return reply.notFound('Sequence not found');
  reply.code(204).send();
});

/** RUNS **/
const createRunSchema = {
  type: 'object',
  required: ['sequenceId', 'cursorAgentId', 'cursorApiKey'],
  properties: {
    sequenceId: { type: 'string', minLength: 1 },
    cursorAgentId: { type: 'string', minLength: 1 },
    cursorApiKey: { type: 'string', minLength: 10 },
    metadata: { type: 'object' }
  }
};

fastify.post('/runs', {
  preHandler: [fastify.authenticate],
  schema: { body: createRunSchema }
}, async (request, reply) => {
  const userId = request.user.sub;
  const { sequenceId, cursorAgentId, cursorApiKey, metadata } = request.body;
  const sequence = await fetchSequence(sequenceId, userId);
  if (!sequence) return reply.notFound('Sequence not found');
  const payload = {
    sequenceId,
    cursorAgentId,
    globalContext: sequence.globalContext,
    targetRepo: sequence.targetRepo,
    targetRef: sequence.targetRef,
    model: sequence.model,
    prompts: sequence.prompts,
    cursorApiKey,
    metadata: metadata || {}
  };
  const insert = await query(
    `INSERT INTO runs (sequence_id, user_id, cursor_agent_id, status, payload)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [sequenceId, userId, cursorAgentId, 'PENDING', payload]
  );
  const run = mapRun(insert.rows[0]);
  try {
    await enqueueRun(run.id, payload);
  } catch (err) {
    fastify.log.error({ err }, 'Failed to enqueue run');
    await query('UPDATE runs SET status=$1, error=$2 WHERE id=$3', ['FAILED', 'Queue error', run.id]);
    return reply.internalServerError('Failed to enqueue run');
  }
  reply.code(202).send({ run });
});

fastify.get('/runs', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const limit = Math.min(Number(request.query.limit || 50), 200);
  const res = await query(
    'SELECT * FROM runs WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2',
    [userId, limit]
  );
  const runs = res.rows.map((row) => mapRun(row));
  reply.send({ runs });
});

fastify.get('/runs/:id', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const res = await query('SELECT * FROM runs WHERE id=$1 AND user_id=$2', [request.params.id, userId]);
  if (res.rowCount === 0) return reply.notFound('Run not found');
  reply.send({ run: mapRun(res.rows[0]) });
});

fastify.get('/runs/:id/logs', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const userId = request.user.sub;
  const runRes = await query('SELECT id FROM runs WHERE id=$1 AND user_id=$2', [request.params.id, userId]);
  if (runRes.rowCount === 0) return reply.notFound('Run not found');
  const logs = await query('SELECT * FROM run_logs WHERE run_id=$1 ORDER BY created_at ASC', [request.params.id]);
  reply.send({
    logs: logs.rows.map((row) => ({
      id: row.id,
      level: row.level,
      message: row.message,
      metadata: row.metadata,
      createdAt: row.created_at
    }))
  });
});

/** CURSOR API PROXY **/
fastify.get('/cursor/agents', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const apiKey = request.headers['x-cursor-api-key'] || request.query.apiKey;
  if (!apiKey) return reply.badRequest('Missing Cursor API key');
  const url = new URL('/v0/agents', CURSOR_API_BASE);
  if (request.query.limit) url.searchParams.set('limit', request.query.limit);
  if (request.query.cursor) url.searchParams.set('cursor', request.query.cursor);
  try {
    const data = await cursorApiRequest(apiKey, url.pathname + url.search);
    reply.send(data);
  } catch (err) {
    const status = err.statusCode || 502;
    reply.code(status).send({ error: 'Cursor API error', details: err.response || err.message });
  }
});

fastify.get('/cursor/agents/:id', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const apiKey = request.headers['x-cursor-api-key'] || request.query.apiKey;
  if (!apiKey) return reply.badRequest('Missing Cursor API key');
  try {
    const data = await cursorApiRequest(apiKey, `/v0/agents/${request.params.id}`);
    reply.send(data);
  } catch (err) {
    const status = err.statusCode || 502;
    reply.code(status).send({ error: 'Cursor API error', details: err.response || err.message });
  }
});

fastify.addHook('onClose', async () => {
  await shutdownQueue().catch(() => {});
  await shutdown().catch(() => {});
});

const port = Number(process.env.PORT || process.env.PORT_API || 8081);
const host = process.env.HOST || '0.0.0.0';

fastify
  .listen({ port, host })
  .then((addr) => fastify.log.info(`API listening at ${addr}`))
  .catch((err) => {
    fastify.log.error(err);
    process.exit(1);
  });
