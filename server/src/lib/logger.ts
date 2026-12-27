import pino from 'pino';

export function createLogger(level = process.env.LOG_LEVEL ?? 'info'): pino.Logger {
  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.passwordHash',
        '*.password_hash',
        '*.token',
        '*.email',
        'password',
        'passwordHash',
        'token',
        'email'
      ],
      censor: '[REDACTED]'
    }
  });
}
