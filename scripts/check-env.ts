/**
 * Validates environment configuration against the real application schema, without starting
 * the server and without printing a single value.
 *
 * This exists because an invalid variable in a deployed environment is reported by the API as
 * an opaque 503 - deliberately, since telling an unauthenticated caller which secret is missing
 * is free reconnaissance. The field names still have to reach the operator somehow. Reading the
 * platform's runtime log is one way; running the same schema locally against candidate values
 * is faster and needs no dashboard access.
 *
 *   npm run env:check              validate the current environment as-is
 *   npm run env:check -- --production   validate it as it would behave on Vercel
 *
 * Exits 0 when the configuration would boot, 1 when it would not.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { EnvValidationError, parseEnv, resolveBackendRoot } from '../src/lib/config/env';

const REQUIRED_IN_PRODUCTION = [
  'MONGODB_URI',
  'FRONTEND_URL',
  'ALLOWED_ORIGINS',
  'JWT_ACCESS_SECRET',
  'REFRESH_TOKEN_SECRET',
] as const;

const RECOMMENDED = [
  'REFRESH_RECOVERY_SECRET',
  'COOKIE_SECURE',
  'COOKIE_SAME_SITE',
  'LOG_LEVEL',
] as const;

function main(): void {
  const asProduction = process.argv.includes('--production');
  const candidate: Record<string, string | undefined> = { ...process.env };

  if (asProduction) {
    // A deployed Vercel function has no .env file, so neither does this simulation.
    candidate.NODE_ENV = 'production';
    delete candidate.PORT;
    console.log('Simulating the deployed runtime: .env is ignored, NODE_ENV=production.');
  } else {
    // Locally the app loads .env through loadEnv(), so mirror that or the report is wrong.
    const envFilePath = resolve(resolveBackendRoot(), '.env');
    if (existsSync(envFilePath)) {
      dotenv.config({
        path: envFilePath,
        override: false,
        quiet: true,
        processEnv: candidate as Record<string, string>,
      });
      console.log('Loaded .env (process environment takes precedence), as the app does.');
    } else {
      console.log('No .env file found; validating the process environment alone.');
    }
  }

  console.log(`Validating environment as NODE_ENV=${candidate.NODE_ENV ?? 'development'}`);
  console.log('Values are never printed - only variable names and constraint messages.\n');

  console.log('Presence (required in production):');
  for (const name of REQUIRED_IN_PRODUCTION) {
    const raw = candidate[name];
    const present = raw !== undefined && raw.trim() !== '';
    console.log(`  ${present ? 'set    ' : 'MISSING'}  ${name}`);
  }
  console.log('\nPresence (recommended):');
  for (const name of RECOMMENDED) {
    const raw = candidate[name];
    const present = raw !== undefined && raw.trim() !== '';
    console.log(`  ${present ? 'set    ' : 'not set'}  ${name}`);
  }

  try {
    parseEnv(candidate);
  } catch (err) {
    if (err instanceof EnvValidationError) {
      console.error(`\nFAIL - ${String(err.issues.length)} problem(s); the API would answer`);
      console.error('every request with 503 SERVICE_CONFIGURATION_ERROR:\n');
      for (const issue of err.issues) {
        console.error(`  ${issue.field}: ${issue.message}`);
      }
      console.error('\nFix these, redeploy, then re-run this check.');
      process.exit(1);
    }
    console.error('\nFAIL - unexpected error while validating configuration.');
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  console.log('\nPASS - this configuration parses; the API would start and serve requests.');
  if (!asProduction) {
    console.log('Re-run with `-- --production` to check it against the production rules.');
  }
}

main();
