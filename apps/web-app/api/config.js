const msInMinute = 60 * 1000;
const msInHour = 60 * msInMinute;
const msInDay = 24 * msInHour;

const env = process.env;

const jwtSecret = env.JWT_SECRET || 'dev-secret-change-me';
if (!env.JWT_SECRET && env.NODE_ENV === 'production') {
  throw new Error('JWT_SECRET must be set in production');
}

function parseNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const config = {
  jwtSecret,
  jwtAccessTokenExpiresIn: env.JWT_ACCESS_TTL || '15m',
  refreshTokenTtlMs: parseNumber(env.REFRESH_TOKEN_TTL_DAYS, 30) * msInDay,
  verificationTokenTtlMs: parseNumber(env.VERIFICATION_TOKEN_TTL_HOURS, 24) * msInHour,
  resetTokenTtlMs: parseNumber(env.RESET_TOKEN_TTL_HOURS, 1) * msInHour,
  exposeDevTokens: env.EXPOSE_DEV_TOKENS === 'true'
};

module.exports = config;
