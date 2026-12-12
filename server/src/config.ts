import dotenv from 'dotenv';

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH || '../.env' });
dotenv.config();

const testSecret = 'test-only-secret-do-not-use-in-production';
if (!process.env.JWT_SECRET && process.env.NODE_ENV !== 'test') {
  throw new Error('JWT_SECRET must be set before starting the API');
}

export const JWT_SECRET = process.env.JWT_SECRET || testSecret;
