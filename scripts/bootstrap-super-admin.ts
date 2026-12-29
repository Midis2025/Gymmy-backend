import { resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { loadEnv, type AppEnv } from '../src/lib/config/env';
import { createLogger } from '../src/lib/config/logger';
import { createDatabaseManager, type DatabaseManager } from '../src/lib/db/database';
import { AppError } from '../src/lib/utils/AppError';
import { AuditLogService } from '../src/services/audit-log.service';
import {
  assertConnectedBootstrapTarget,
  bootstrapSuperAdminSchema,
  ensureNoExistingSuperAdmin,
  inspectExistingSuperAdminState,
  parseAndValidateBootstrapTarget,
  provisionInitialSuperAdmin,
} from '../src/services/super-admin-bootstrap.service';

export interface BootstrapPrompter {
  askText(question: string): Promise<string>;
  askHidden(question: string): Promise<string>;
  close(): void;
}

export interface BootstrapCliOutput {
  info(message: string): void;
  error(message: string): void;
}

export interface RunBootstrapCliDeps {
  argv?: readonly string[];
  env?: AppEnv;
  loadEnvFn?: () => AppEnv;
  createDbManager?: (env: AppEnv) => DatabaseManager;
  prompter?: BootstrapPrompter;
  output?: BootstrapCliOutput;
  auditService?: AuditLogService;
}

export function assertSafeCliArgs(argv: readonly string[]): void {
  const args = argv.slice(2);
  if (args.length === 0) {
    return;
  }

  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    return;
  }

  throw new AppError(
    400,
    'CLI_ARGS_FORBIDDEN',
    'Passing passwords, emails, or credential flags as CLI arguments is forbidden. Run interactively without arguments.',
  );
}

function createInteractivePrompter(): BootstrapPrompter {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });

  const askText = (question: string): Promise<string> =>
    new Promise((resolveAnswer) => {
      rl.question(question, (answer) => {
        resolveAnswer(answer);
      });
    });

  const askHidden = (question: string): Promise<string> =>
    new Promise((resolveAnswer, rejectAnswer) => {
      const stdin = process.stdin;
      const stdout = process.stdout;

      if (!stdin.isTTY) {
        rl.question(question, (answer) => {
          resolveAnswer(answer);
        });
        return;
      }

      rl.pause();
      stdout.write(question);

      const wasRaw = stdin.isRaw;
      stdin.setRawMode(true);
      stdin.resume();

      let buffer = '';

      const cleanup = (): void => {
        stdin.off('data', onData);
        stdin.setRawMode(wasRaw);
        rl.resume();
      };

      const onData = (chunk: Buffer): void => {
        const text = chunk.toString('utf8');
        for (const ch of text) {
          if (ch === '\u0003') {
            stdout.write('\n');
            cleanup();
            rejectAnswer(
              new AppError(499, 'BOOTSTRAP_ABORTED', 'Bootstrap cancelled by operator.'),
            );
            return;
          }
          if (ch === '\r' || ch === '\n') {
            stdout.write('\n');
            cleanup();
            resolveAnswer(buffer);
            return;
          }
          if (ch === '\u007f' || ch === '\b') {
            if (buffer.length > 0) {
              buffer = buffer.slice(0, -1);
            }
            continue;
          }
          buffer += ch;
        }
      };

      stdin.on('data', onData);
    });

  return {
    askText,
    askHidden,
    close: () => {
      rl.close();
    },
  };
}

export async function runBootstrapCli(deps: RunBootstrapCliDeps = {}): Promise<number> {
  const argv = deps.argv ?? process.argv;
  const output: BootstrapCliOutput = deps.output ?? {
    info: (msg) => {
      console.log(msg);
    },
    error: (msg) => {
      console.error(msg);
    },
  };

  if (argv.slice(2).includes('--help') || argv.slice(2).includes('-h')) {
    output.info(
      [
        'Gymmy Initial Super-Admin Bootstrap CLI (Local Development Only)',
        'Usage: npm run bootstrap:super-admin',
        'Prompts interactively for full name, email, hidden password, and explicit confirmation.',
      ].join('\n'),
    );
    return 0;
  }

  let dbManager: DatabaseManager | null = null;
  let prompter: BootstrapPrompter | null = null;

  try {
    assertSafeCliArgs(argv);

    const env = deps.env ?? (deps.loadEnvFn ?? loadEnv)();
    const target = parseAndValidateBootstrapTarget(env);
    const logger = createLogger({ NODE_ENV: env.NODE_ENV, LOG_LEVEL: 'error' });

    dbManager = deps.createDbManager
      ? deps.createDbManager(env)
      : createDatabaseManager(env, logger);

    await dbManager.connect();
    assertConnectedBootstrapTarget(target);

    await ensureNoExistingSuperAdmin();
    const existingState = await inspectExistingSuperAdminState();

    prompter = deps.prompter ?? createInteractivePrompter();

    output.info('');
    output.info('=== Gymmy Initial Super-Admin Bootstrap ===');
    if (existingState === 'interrupted_pending') {
      output.info('Notice        : Recovering an interrupted previous bootstrap attempt.');
      output.info('                Enter the matching name, email, and password to finalize.');
    }
    output.info(`Environment   : ${env.NODE_ENV}`);
    output.info(`Database Host : ${target.hostDisplay}`);
    output.info(`Database Name : ${target.dbName}`);
    output.info('===========================================');
    output.info('');

    const name = await prompter.askText('Full name: ');
    const email = await prompter.askText('Email address: ');
    const password = await prompter.askHidden('Password (hidden): ');
    const confirmPassword = await prompter.askHidden('Confirm password (hidden): ');

    const validated = bootstrapSuperAdminSchema.parse({
      name,
      email,
      password,
      confirmPassword,
    });

    output.info('');
    output.info('Review provisioning target (no password values shown):');
    output.info(`  Environment    : ${env.NODE_ENV}`);
    output.info(`  Database       : ${target.dbName} (${target.hostDisplay})`);
    output.info(`  Full name      : ${validated.name}`);
    output.info(`  Email          : ${validated.email}`);
    output.info('  Role           : super_admin');
    output.info('  Account status : active');
    output.info('');

    const confirmation = await prompter.askText('Type "CONFIRM" to create this super_admin: ');
    if (confirmation.trim() !== 'CONFIRM') {
      output.error('Provisioning cancelled: explicit "CONFIRM" acknowledgment was not provided.');
      return 1;
    }

    const auditService = deps.auditService ?? new AuditLogService(logger);
    const created = await provisionInitialSuperAdmin(env, validated, { auditService });

    output.info('');
    output.info('Initial super_admin provisioned successfully:');
    output.info(`  User ID        : ${created.id}`);
    output.info(`  Email          : ${created.email}`);
    output.info(`  Role           : ${created.role}`);
    output.info(`  Account status : ${created.accountStatus}`);
    output.info('');
    return 0;
  } catch (err) {
    if (err instanceof ZodError) {
      const summary = err.issues
        .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
        .join('; ');
      output.error(`[VALIDATION_ERROR] ${summary}`);
    } else if (err instanceof AppError) {
      output.error(`[${err.code}] ${err.message}`);
    } else if (err instanceof Error) {
      output.error(`[BOOTSTRAP_FAILED] ${err.message}`);
    } else {
      output.error('[BOOTSTRAP_FAILED] Unknown bootstrap error.');
    }
    return 1;
  } finally {
    prompter?.close();
    if (dbManager) {
      await dbManager.disconnect().catch(() => undefined);
    }
  }
}

async function main(): Promise<void> {
  const exitCode = await runBootstrapCli();
  process.exitCode = exitCode;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  void main();
}
