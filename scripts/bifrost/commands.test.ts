// The task table must never point at something that is not there: every
// documented example plans cleanly, and every script, workspace script and
// file a plan names exists. Renaming an npm script without updating the table
// fails here, not on someone's terminal.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMMANDS, COMPOSE_COMBINATIONS, TEST_ALL, UsageError, type Step } from './commands.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function scriptsOf(workspace: string | undefined): Record<string, string> {
  const file = path.join(ROOT, workspace ?? '', 'package.json');
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { scripts: Record<string, string> }).scripts;
}

/** What each step names that has to exist; empty when it names nothing checkable. */
function problems(step: Step): string[] {
  if (step.kind !== 'exec') return [];
  const { cmd, args } = step;
  const found: string[] = [];
  if (cmd === 'npm' && (args[0] === 'run' || args[0] === 'test' || args[0] === 'start')) {
    const script = args[0] === 'run' ? (args[1] as string) : args[0];
    const w = args.indexOf('-w');
    const workspace = w < 0 ? undefined : args[w + 1];
    if (!(script in scriptsOf(workspace)))
      found.push(`no "${script}" script in ${workspace ?? 'the root'}`);
  }
  if (cmd === 'tsx' || cmd === 'sh' || cmd === 'bash') {
    const file = args[0] as string;
    if (file !== '-c' && !fs.existsSync(path.join(ROOT, file))) found.push(`no file ${file}`);
  }
  if (cmd === 'docker') {
    // `-f <file>` names a compose file or Dockerfile; `logs -f` (follow) and
    // `rm -f` (force) are flags, and name no file.
    args.forEach((arg, i) => {
      const file = args[i + 1];
      if (
        arg === '-f' &&
        file &&
        /(\.ya?ml|Dockerfile)$/.test(file) &&
        !fs.existsSync(path.join(ROOT, file))
      )
        found.push(`no file ${file}`);
    });
  }
  return found;
}

describe('./bifrost task table', () => {
  const ctx = { cwd: ROOT, platform: 'darwin' as const };

  it('has unique command names', () => {
    const names = COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const command of COMMANDS) {
    for (const [example] of command.examples) {
      it(`plans "./bifrost ${example}" against things that exist`, () => {
        const [name, ...args] = example.split(' ');
        expect(name).toBe(command.name);
        const steps = command.plan(args, ctx);
        expect(steps.length).toBeGreaterThan(0);
        expect(steps.flatMap(problems)).toEqual([]);
      });
    }
    for (const [sub] of command.subcommands ?? []) {
      // Optional `[...]` parts dropped; one that needs a value (`<slug>`) can't be planned bare.
      const [name, ...args] = sub.replace(/ \[[^\]]*\]/g, '').split(' ');
      if (args.some((a) => a.includes('<'))) continue;
      it(`plans the subcommand "./bifrost ${sub}"`, () => {
        expect(name).toBe(command.name);
        expect(command.plan(args, ctx).flatMap(problems)).toEqual([]);
      });
    }
  }

  it('names real things in test all and every docker combination', () => {
    expect(TEST_ALL.flatMap(problems)).toEqual([]);
    const plan = COMMANDS.find((c) => c.name === 'docker')?.plan(['config'], ctx) ?? [];
    expect(plan).toHaveLength(COMPOSE_COMBINATIONS.length);
    expect(plan.flatMap(problems)).toEqual([]);
  });

  it('checks the same compose combinations CI validates', () => {
    const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const lines = [...ci.matchAll(/docker compose (.*?) ?config -q/g)].map((m) =>
      (m[1] as string).split(' ').filter(Boolean),
    );
    expect(lines).toEqual(COMPOSE_COMBINATIONS);
  });

  it('refuses what it does not understand with a usage error', () => {
    const plan = (name: string, args: string[]): unknown =>
      COMMANDS.find((c) => c.name === name)?.plan(args, ctx);
    expect(() => plan('db', ['generate'])).toThrow(UsageError);
    expect(() => plan('test', ['unit', 'nope'])).toThrow(UsageError);
    expect(() => plan('test', ['--', 'x'])).toThrow(UsageError);
    expect(() => plan('docker', ['up', 'api', '--obs'])).toThrow(UsageError);
    expect(() => plan('build', ['--bogus'])).toThrow(UsageError);
    expect(() => plan('restore', [])).toThrow(UsageError);
  });

  it('runs the standalone site on a port without a proxy, and behind one with --network', () => {
    const docker = COMMANDS.find((c) => c.name === 'docker');
    const local = docker?.plan(['up', 'standalone', '--port', '9000'], ctx) ?? [];
    expect(local.map((step) => (step.kind === 'exec' ? step.args[0] : ''))).toEqual([
      'build',
      '-c',
      'run',
    ]);
    expect(local[2]).toMatchObject({
      args: expect.arrayContaining(['--read-only', '--cap-drop', 'ALL', '-p', '9000:8080']),
    });
    const proxied = docker?.plan(['up', 'standalone', '--network', 'proxy'], ctx) ?? [];
    expect(proxied).toEqual([
      expect.objectContaining({ cmd: 'docker', env: { BIFROST_DOCKER_NETWORK: 'proxy' } }),
    ]);
    expect(() =>
      docker?.plan(['up', 'standalone', '--network', 'proxy', '--port', '9000'], ctx),
    ).toThrow(UsageError);
    expect(() => docker?.plan(['up', 'api', '--port', '9000'], ctx)).toThrow(UsageError);
    expect(() => docker?.plan(['up', 'standalone', '--port', '70000'], ctx)).toThrow(UsageError);
  });

  it('deploys the published standalone image, newest by default or one tag', () => {
    const docker = COMMANDS.find((c) => c.name === 'docker');
    expect(docker?.plan(['deploy'], ctx)).toEqual([
      expect.objectContaining({ cmd: 'bash', args: ['scripts/deploy-standalone.sh'] }),
    ]);
    expect(docker?.plan(['deploy', '2.3.0'], ctx)).toEqual([
      expect.objectContaining({ cmd: 'bash', args: ['scripts/deploy-standalone.sh', '2.3.0'] }),
    ]);
    expect(() => docker?.plan(['deploy', '2.3.0', '2.3.1'], ctx)).toThrow(UsageError);
    // --port is the script's BIFROST_HOST_PORT; any other flag is refused, not ignored.
    expect(docker?.plan(['deploy', '2.3.0', '--port', '8004'], ctx)).toEqual([
      expect.objectContaining({ env: { BIFROST_HOST_PORT: '8004' } }),
    ]);
    for (const bad of [
      ['--port', '0'],
      ['--port', '70000'],
      ['--network', 'proxy'],
      ['--obs'],
      ['--', 'x'],
    ]) {
      expect(() => docker?.plan(['deploy', '2.3.0', ...bad], ctx), bad.join(' ')).toThrow(
        UsageError,
      );
    }
  });

  it('smoke-tests the image and the deploy script against it', () => {
    const plan = COMMANDS.find((c) => c.name === 'docker')?.plan(['smoke', 'img:1'], ctx) ?? [];
    expect(plan.map((step) => (step.kind === 'exec' ? step.args : []))).toEqual([
      ['scripts/standalone-smoke.sh', 'img:1'],
      ['scripts/deploy-standalone-smoke.sh', 'img:1'],
    ]);
  });

  it('publishes a ref through the workflow that exists, and needs the ref', () => {
    const docker = COMMANDS.find((c) => c.name === 'docker');
    expect(fs.existsSync(path.join(ROOT, '.github', 'workflows', 'publish-image.yml'))).toBe(true);
    expect(docker?.plan(['publish', 'v2.3.0'], ctx)).toEqual([
      expect.objectContaining({
        cmd: 'gh',
        args: ['workflow', 'run', 'publish-image.yml', '--ref', 'v2.3.0'],
      }),
    ]);
    expect(() => docker?.plan(['publish'], ctx)).toThrow(UsageError);
    expect(() => docker?.plan(['publish', 'v2.3.0', '--port', '1'], ctx)).toThrow(UsageError);
  });

  it('runs the whole Mac setup from one command, and stops the Docker pieces after a foreground run', () => {
    const plan = (name: string, args: string[], platform: NodeJS.Platform = 'darwin') =>
      (COMMANDS.find((c) => c.name === name)?.plan(args, { cwd: ROOT, platform }) ?? []).map(
        (step) =>
          step.kind === 'exec'
            ? `${step.always ? 'after: ' : ''}${step.cmd} ${step.args.join(' ')}`
            : step.label,
      );
    const webMac = 'compose -f compose/web.yml -f compose/web.bridge.yml --env-file .env';
    expect(plan('start', ['--web', 'docker', '--obs'])).toEqual([
      'check the ports this run needs are free',
      'sh scripts/observability.sh up',
      `docker ${webMac} up -d --build`,
      'npm start -- --web docker --otel',
      `after: docker ${webMac} down`,
      'after: sh scripts/observability.sh down',
    ]);
    // A service stays up: its Docker pieces start after it and are never stopped.
    expect(plan('service', ['pm2', '--web', 'docker', '--obs'])).toEqual([
      'sh scripts/start-pm2.sh --web docker --otel',
      'sh scripts/observability.sh up',
      `docker ${webMac} up -d --build`,
    ]);
    expect(plan('start', [])).toEqual(['check the ports this run needs are free', 'npm start']);
    expect(plan('service', ['launchd', '--standalone'])).toEqual([
      'sh scripts/start-launchd.sh --standalone',
    ]);
    const refused = (name: string, args: string[], platform: NodeJS.Platform = 'darwin') =>
      expect(() =>
        COMMANDS.find((c) => c.name === name)?.plan(args, { cwd: ROOT, platform }),
      ).toThrow(UsageError);
    refused('start', ['--web', 'docker'], 'linux');
    refused('start', ['--standalone', '--web', 'none']);
    refused('start', ['--standalone', '--obs']);
    refused('start', ['--obs', '--otel']);
    refused('start', ['--web', 'cloud']);
    refused('service', ['--web', 'docker']);
  });

  it('backs up through the agent, or into a folder with --local <dir>', () => {
    const backup = (args: string[], platform: NodeJS.Platform = 'darwin') =>
      COMMANDS.find((c) => c.name === 'backup')?.plan(args, { cwd: ROOT, platform });
    expect(backup([])).toEqual([
      { kind: 'exec', cmd: 'sh', args: ['scripts/backup-agent.sh', 'run', '--force'] },
    ]);
    expect(
      COMMANDS.find((c) => c.name === 'backup')?.plan(['--local', 'out', '--meta'], {
        cwd: '/tmp/somewhere',
        platform: 'linux',
      }),
    ).toEqual([
      {
        kind: 'exec',
        cmd: 'tsx',
        args: ['scripts/backup.ts', '--out', '/tmp/somewhere/out', '--meta'],
      },
    ]);
    expect(() => backup(['--local'])).toThrow(UsageError);
    expect(() => backup([], 'linux')).toThrow(UsageError);
    expect(() => backup(['--include-env'])).toThrow(UsageError);
    expect(() => backup(['agent', 'status', '--local'])).toThrow(UsageError);
  });

  it('runs a relative restore path from where the caller stood', () => {
    const steps = COMMANDS.find((c) => c.name === 'restore')?.plan(['backups/x.zip'], {
      cwd: '/tmp/somewhere',
      platform: 'darwin',
    });
    expect(steps?.[0]).toMatchObject({
      args: ['scripts/restore.ts', '/tmp/somewhere/backups/x.zip'],
    });
  });
});
