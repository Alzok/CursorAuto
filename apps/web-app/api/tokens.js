const { randomBytes, randomUUID } = require('crypto');
const argon2 = require('argon2');

function generateSecret(bytes = 32) {
  return randomBytes(bytes).toString('hex');
}

function createTokenPair(bytes = 32) {
  return { id: randomUUID(), token: generateSecret(bytes) };
}

function encodeToken({ id, token }) {
  return `${id}.${token}`;
}

function decodeToken(value) {
  if (typeof value !== 'string') return null;
  const dot = value.indexOf('.');
  if (dot <= 0 || dot === value.length - 1) return null;
  const id = value.slice(0, dot);
  const token = value.slice(dot + 1);
  if (!id || !token) return null;
  return { id, token };
}

async function hashToken(token) {
  return argon2.hash(token);
}

async function verifyToken(hash, token) {
  try {
    return await argon2.verify(hash, token);
  } catch {
    return false;
  }
}

module.exports = {
  generateSecret,
  createTokenPair,
  encodeToken,
  decodeToken,
  hashToken,
  verifyToken
};
