const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '../..');
const logger = { info() {}, warn() {}, error() {}, fatal() {} };
const logging = { createLogger: () => logger };

function load(file, dependencies, runtime) {
  const filename = path.join(root, file);
  const module = { exports: {} };
  function fixtureRequire(name) {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
    return dependencies[name];
  }
  fixtureRequire.main = {};
  vm.runInNewContext(readFileSync(filename, 'utf8'), {
    require: fixtureRequire,
    module,
    __dirname: path.dirname(filename),
    process: runtime,
    console: logger,
    setTimeout,
    clearTimeout,
  });
  return module.exports;
}

function launch(
  args,
  { live = false, testStatus = 0, finishBot = async () => {}, hostEnv = {}, hostExecArgv = [] } = {}
) {
  const events = [];
  const runtime = Object.assign(new EventEmitter(), {
    argv: ['node', 'combined.js', ...args],
    env: { ...hostEnv },
    execPath: '/test/node',
    execArgv: hostExecArgv,
    exit(code) {
      events.push(`exit:${code}`);
    },
  });
  const mode = load('src/core/runModes.js', { './logger': logging }, runtime);
  const server = {};
  const dependencies = {
    dotenv: { config() {} },
    fs: { existsSync: () => true },
    path,
    'node:child_process': {
      spawnSync(executable, argv, options) {
        assert.equal(executable, runtime.execPath);
        assert.deepEqual(Array.from(argv), [path.join(root, 'tests/regressionRunner.js')]);
        assert.equal(options.stdio, 'inherit');
        assert.deepEqual(Object.keys(options.env), []);
        events.push('tests');
        return { status: testStatus };
      },
    },
    './logger': logging,
    './runModes': mode,
    '../utils/inputSanitizer': { sanitizePath: value => value },
    '../web/statusServer': {
      initStatusServer({ demoMode }) {
        events.push(demoMode ? 'demo' : 'status');
        return Promise.resolve(server);
      },
      async shutdownGracefully(instance) {
        assert.equal(instance, server);
        events.push('status:closed');
      },
    },
  };
  if (live) {
    Object.assign(runtime.env, {
      DISCORD_TOKEN: 'dummy-discord-credential',
      OPENAI_API_KEY: 'dummy-openai-credential',
    });
    Object.assign(dependencies, {
      '../utils/securityUtils': {
        validateEnvironmentVariables() {
          events.push('validated');
        },
      },
      './chimpGPT': {
        async startBot() {
          events.push('bot');
        },
        async shutdownGracefully() {
          events.push('bot:cleanup');
          await finishBot();
          events.push('bot:closed');
        },
      },
      '../utils/startupMessageCoordinator': {
        async dyingGasp() {
          events.push('notice');
        },
      },
    });
  }
  const app = load('src/core/combined.js', dependencies, runtime);
  return { app, events, runtime };
}

for (const args of [
  ['--mode', 'demo'],
  ['--demo'],
  ['--mode', 'demo', '--bot-only'],
  ['--demo', '--bot-only'],
]) {
  test(`${args.join(' ')} starts only the demo status server with no bot credentials`, async () => {
    const { app, events } = launch(args);
    await app.startCombinedApp();
    assert.deepEqual(events, ['demo']);
  });
}

test('test mode takes precedence over component flags and reports runner failure', async () => {
  for (const status of [0, 1]) {
    const { app, events, runtime } = launch(['--mode', 'test', '--bot-only', '--demo'], {
      testStatus: status,
      hostEnv: {
        PATH: '/host/bin',
        TMPDIR: '/host/tmp',
        DISCORD_TOKEN: 'dummy-discord-credential',
        OPENAI_API_KEY: 'dummy-openai-credential',
        NODE_OPTIONS: '--require /host/preload.js',
        DOTENV_CONFIG_PATH: '/host/config',
      },
      hostExecArgv: ['--require', '/host/preload.js'],
    });
    await app.startCombinedApp();
    assert.deepEqual(events, ['tests']);
    assert.equal(runtime.exitCode, status);
  }
});

test('combined shutdown awaits the bot before closing HTTP and exiting, even on repeated signals', async () => {
  let releaseBot;
  const blocked = new Promise(resolve => {
    releaseBot = resolve;
  });
  const { app, events, runtime } = launch(['--mode', 'production'], {
    live: true,
    finishBot: () => blocked,
  });
  await app.startCombinedApp();
  assert.deepEqual(events, ['validated', 'status', 'bot']);
  runtime.emit('SIGTERM');
  await new Promise(setImmediate);
  runtime.emit('SIGINT');
  await new Promise(setImmediate);
  assert.deepEqual(events.slice(3), ['notice', 'bot:cleanup']);
  releaseBot();
  await new Promise(setImmediate);
  assert.deepEqual(events.slice(3), [
    'notice',
    'bot:cleanup',
    'bot:closed',
    'status:closed',
    'exit:0',
  ]);
});

test('imported bot cleanup awaits Discord destruction and does not own process exit', async () => {
  const runtime = new EventEmitter();
  runtime.env = {};
  runtime.exit = code => assert.fail(`Imported bot called process.exit(${code})`);
  const events = [];
  let releaseDiscord;
  const disconnected = new Promise(resolve => {
    releaseDiscord = resolve;
  });
  const bot = load(
    'src/core/chimpGPT.js',
    {
      dotenv: { config() {} },
      'discord.js': {
        Client: class {
          destroy() {
            events.push('discord');
            return disconnected;
          }
        },
        GatewayIntentBits: {},
        Partials: {},
      },
      openai: class {},
      '../plugins/pluginManager': { executeHook: async name => events.push(name) },
      '../commands/commandHandler': {},
      './eventHandlers/clientEventHandler': {},
      '../web/statusManager': {},
      '../handlers/imageGenerationHandler': {},
      '../handlers/directMessageHandler': {},
      '../handlers/responseFormatter': {},
      '../handlers/messageRelationships': {},
      './processors/functionCallProcessor': {},
      './logger': { logger, discord: logger },
      './configValidator': { OPENAI_API_KEY: 'dummy-openai-credential' },
      '../conversation/optimizationPatch': { shutdown: async () => events.push('optimization') },
      './statsStorage': { saveStats: async () => events.push('stats') },
      './openaiFetch': {},
      '../../package.json': { version: '0.0.0-test' },
      '../conversation/conversationManagerSelector': {
        shutdown: async () => events.push('conversations'),
      },
      './healthCheck': { stats: {} },
    },
    runtime
  );
  assert.deepEqual(runtime.eventNames(), []);
  const cleanup = bot.shutdownGracefully('SIGTERM');
  await new Promise(setImmediate);
  assert.deepEqual(events, ['onBotShutdown', 'stats', 'conversations', 'discord']);
  releaseDiscord();
  await cleanup;
  assert.equal(events.at(-1), 'optimization');
});
