/**
 * ChimpGPT Combined Application
 *
 * This script runs both the Discord bot and status server in a single process.
 * It provides a unified entry point for the application while maintaining
 * separation of concerns between the bot and status server.
 *
 * Supports different run modes via command-line arguments:
 * - --mode [production|development|test|demo]
 * - --status-only: Run only the status server
 * - --bot-only: Run only the Discord bot
 * - --demo: Enable demo mode (generates mock data)
 * - --debug: Enable debug logging
 * - --quiet: Minimize logging (errors only)
 *
 * @module CombinedApp
 * @author Brett
 * @version 1.1.0
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { createLogger } = require('./logger');
const { parseRunMode } = require('./runModes');
const { sanitizePath } = require('../utils/inputSanitizer');

// Parse run mode from command-line arguments
const runConfig = parseRunMode();

// Configure logger based on run mode
const logger = createLogger('combined', { level: runConfig.logLevel });

let bot;
let statusServer;
let statusStartup;
let stopping = false;

/**
 * Ensure required directories exist
 */
function ensureDirectories() {
  const directories = ['assets/logs', 'data', 'data/conversations', 'assets/pfp'];

  directories.forEach(dir => {
    // Sanitize the directory path to prevent path traversal
    const sanitizedDir = sanitizePath(dir);
    const dirPath = path.join(__dirname, '..', '..', sanitizedDir);

    // Validate that the resolved path stays within the project directory
    const resolvedPath = path.resolve(dirPath);
    const projectRoot = path.resolve(__dirname, '..', '..');
    if (!resolvedPath.startsWith(projectRoot)) {
      logger.error(`Path traversal attempt blocked for directory: ${dir}`);
      return;
    }

    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
      logger.info(`Created directory: ${sanitizedDir}`);
    }
  });
}

/**
 * Start the combined application based on run configuration
 */
async function startCombinedApp() {
  try {
    logger.info(`Starting ChimpGPT in ${runConfig.mode} mode`);

    if (runConfig.enableTests) {
      const { spawnSync } = require('node:child_process');
      const result = spawnSync(
        process.execPath,
        [path.join(__dirname, '../../tests/regressionRunner.js')],
        {
          stdio: 'inherit',
          // The regression runner supplies its own dummy configuration. Do not
          // forward .env values, provider keys, or runtime preload options to it.
          env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
        }
      );
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
      return;
    }

    if (!runConfig.demoMode) {
      require('../utils/securityUtils').validateEnvironmentVariables();
      ensureDirectories();
    }

    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => shutdown(signal));
    }
    process.on('uncaughtException', error => shutdown('crash', error));
    process.on('unhandledRejection', reason =>
      shutdown('unhandledRejection', new Error(String(reason)))
    );

    // Start components based on configuration
    if (runConfig.enableStatusServer) {
      logger.info('Starting status server...');
      statusServer = require('../web/statusServer');
      statusStartup = statusServer.initStatusServer({ demoMode: runConfig.demoMode });
      await statusStartup;
      logger.info('Status server started successfully');
    }

    if (runConfig.enableDiscordBot && !stopping) {
      logger.info('Starting Discord bot...');
      bot = require('./chimpGPT');
      await bot.startBot();
      logger.info('Discord bot started successfully');
    }

    if (!stopping) logger.info('ChimpGPT startup complete');
  } catch (error) {
    await shutdown('startupError', error);
  }
}

// This entry point alone owns process exit. Imported components only clean up.
async function shutdown(reason, cause) {
  if (stopping) return;
  stopping = true;
  let exitCode = cause ? 1 : 0;
  logger.info({ reason }, 'Shutting down gracefully...');
  if (cause) logger.error({ error: cause }, 'Application error');
  const timeout = setTimeout(() => {
    logger.fatal('Forced exit due to shutdown timeout');
    process.exit(1);
  }, 10000);

  if (bot) {
    let noticeTimeout;
    try {
      // The monitoring message must be sent before destroying Discord.
      // Do not let a stalled Discord edit consume the entire shutdown budget.
      await Promise.race([
        require('../utils/startupMessageCoordinator').dyingGasp(reason, cause),
        new Promise(resolve => {
          noticeTimeout = setTimeout(resolve, 2000);
        }),
      ]);
    } catch (error) {
      logger.warn({ error }, 'Could not update shutdown notice');
    } finally {
      clearTimeout(noticeTimeout);
    }
    try {
      await bot.shutdownGracefully(reason, cause);
    } catch (error) {
      logger.error({ error }, 'Bot cleanup failed');
      exitCode = 1;
    }
  }

  if (statusStartup) {
    try {
      const instance = await statusStartup;
      await statusServer.shutdownGracefully(instance, reason, cause);
    } catch (error) {
      logger.error({ error }, 'Status server startup or cleanup failed');
      exitCode = 1;
    }
  }
  clearTimeout(timeout);
  process.exit(exitCode);
}

module.exports = { startCombinedApp };

// Start the application when run directly
if (require.main === module) {
  startCombinedApp();
}
