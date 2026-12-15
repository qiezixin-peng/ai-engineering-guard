import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resolveCommandForPlatform } from '../../src/adapters/command/command-runner.js';
import { PACKAGE_ROOT } from '../../src/config/schema-validator.js';

const DIST_CLI_PATH = path.join(PACKAGE_ROOT, 'dist', 'cli', 'index.js');
const PACKAGE_JSON_PATH = path.join(PACKAGE_ROOT, 'package.json');
const tempDirs: string[] = [];

function createMinimalGuardRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aeg-check-self-'));
  tempDirs.push(dir);

  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'aeg-script-test@example.com'], {
    cwd: dir,
    windowsHide: true,
  });
  execFileSync('git', ['config', 'user.name', 'AEG Script Test'], {
    cwd: dir,
    windowsHide: true,
  });

  fs.mkdirSync(path.join(dir, '.engineering-guard'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/index.ts'), 'export const ok = true;\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.aeg/\n');
  fs.writeFileSync(
    path.join(dir, '.engineering-guard/config.yaml'),
    `schema_version: 1
project:
  name: script-check-repo
  languages: [typescript]
  baseline_ref: main
analysis:
  default_mode: balanced
gates:
  local:
    block_on: [test_failure, invalid_config]
`,
  );
  fs.writeFileSync(
    path.join(dir, '.engineering-guard/modules.yaml'),
    `schema_version: 1
modules:
  core:
    paths: [src/**]
    depends_on: []
`,
  );
  fs.writeFileSync(
    path.join(dir, '.engineering-guard/tests.yaml'),
    `schema_version: 1
suites:
  unit:
    framework: command
    command:
      executable: node
      args: [-e, "console.log('ok')"]
      cwd: .
      timeout: 30s
    covers: [core]
    level: unit
    critical: true
`,
  );

  execFileSync('git', ['add', '-A'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'baseline'], { cwd: dir, windowsHide: true });
  return dir;
}

beforeAll(() => {
  if (!fs.existsSync(DIST_CLI_PATH)) {
    const tscBin = path.join(PACKAGE_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    execFileSync(process.execPath, [tscBin, '-p', 'tsconfig.json'], {
      cwd: PACKAGE_ROOT,
      windowsHide: true,
    });
  }
});

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('package.json check-self script', () => {
  it('defines a complete, non-truncated check-self command pointing to existing ./bin/aeg.js', () => {
    const raw = fs.readFileSync(PACKAGE_JSON_PATH, 'utf8');
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    const script = pkg.scripts?.['check-self'];

    expect(script).toBe('node ./bin/aeg.js check --format agent-summary');
    expect(script).not.toMatch(/node\s+\.\/bin\/?$/);
    expect(pkg.scripts?.['check:self']).toBe('node ./bin/aeg.js check --format agent-summary');

    const tokens = script!.trim().split(/\s+/);
    expect(tokens[0]).toBe('node');
    expect(tokens[1]).toBe('./bin/aeg.js');
    expect(tokens.slice(2)).toEqual(['check', '--format', 'agent-summary']);

    const entryPath = path.resolve(PACKAGE_ROOT, tokens[1]!);
    expect(fs.existsSync(entryPath)).toBe(true);
    expect(fs.statSync(entryPath).isFile()).toBe(true);
  });

  it('resolves and executes npm run check-self from repository root without script/path parse errors', () => {
    const targetRepo = createMinimalGuardRepo();
    const resolved = resolveCommandForPlatform(
      'npm',
      ['run', 'check-self', '--silent', '--', '--cwd', targetRepo],
      false,
    );
    const result = spawnSync(resolved.command, resolved.args, {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      shell: resolved.shell,
      windowsHide: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.stderr).not.toContain('Missing script');
    expect(result.stderr).not.toContain('Cannot find module');
    expect(result.status).toBe(0);

    const summary = JSON.parse(result.stdout) as {
      outcome: string;
      workflow_action: string;
      mode: string;
      policy: string;
    };
    expect(summary.outcome).toBe('passed');
    expect(summary.workflow_action).toBe('continue');
    expect(summary.policy).toBe('local');
  }, 30_000);
});

describe('package.json check:self script', () => {
  it('defines check:self with --format agent-summary matching check-self', () => {
    const raw = fs.readFileSync(PACKAGE_JSON_PATH, 'utf8');
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    const script = pkg.scripts?.['check:self'];

    expect(script).toBe('node ./bin/aeg.js check --format agent-summary');
    expect(script).toBe(pkg.scripts?.['check-self']);

    const tokens = script!.trim().split(/\s+/);
    expect(tokens[0]).toBe('node');
    expect(tokens[1]).toBe('./bin/aeg.js');
    expect(tokens.slice(2)).toEqual(['check', '--format', 'agent-summary']);

    const entryPath = path.resolve(PACKAGE_ROOT, tokens[1]!);
    expect(fs.existsSync(entryPath)).toBe(true);
    expect(fs.statSync(entryPath).isFile()).toBe(true);
  });

  it('resolves and executes npm run check:self with agent-summary output and exit code 0 on passing repo', () => {
    const targetRepo = createMinimalGuardRepo();
    const resolved = resolveCommandForPlatform(
      'npm',
      ['run', 'check:self', '--silent', '--', '--cwd', targetRepo],
      false,
    );
    const result = spawnSync(resolved.command, resolved.args, {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      shell: resolved.shell,
      windowsHide: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.stderr).not.toContain('Missing script');
    expect(result.stderr).not.toContain('Cannot find module');
    expect(result.status).toBe(0);

    const summary = JSON.parse(result.stdout) as {
      outcome: string;
      workflow_action: string;
      policy: string;
    };
    expect(summary.outcome).toBe('passed');
    expect(summary.workflow_action).toBe('continue');
    expect(summary.policy).toBe('local');
  }, 30_000);

  it('preserves AEG business exit code semantics (e.g. 5 on blocked incomplete) when invoked via npm run check:self', () => {
    const targetRepo = createMinimalGuardRepo();
    fs.mkdirSync(path.join(targetRepo, 'src/uncovered'), { recursive: true });
    fs.writeFileSync(path.join(targetRepo, 'src/uncovered/index.ts'), 'export const uncovered = 1;\n');
    fs.writeFileSync(
      path.join(targetRepo, '.engineering-guard/config.yaml'),
      `schema_version: 1
project:
  name: script-check-repo
  languages: [typescript]
  baseline_ref: main
analysis:
  default_mode: balanced
gates:
  local:
    block_on: [test_failure, invalid_config, incomplete]
`,
    );
    fs.writeFileSync(
      path.join(targetRepo, '.engineering-guard/modules.yaml'),
      `schema_version: 1
modules:
  core:
    paths: [src/index.ts]
    depends_on: []
  uncovered:
    paths: [src/uncovered/**]
    depends_on: []
`,
    );
    execFileSync('git', ['add', '-A'], { cwd: targetRepo, windowsHide: true });
    execFileSync('git', ['commit', '-m', 'add uncovered module'], { cwd: targetRepo, windowsHide: true });

    fs.writeFileSync(path.join(targetRepo, 'src/uncovered/index.ts'), 'export const uncovered = 2;\n');

    const resolved = resolveCommandForPlatform(
      'npm',
      ['run', 'check:self', '--silent', '--', '--cwd', targetRepo],
      false,
    );
    const result = spawnSync(resolved.command, resolved.args, {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      shell: resolved.shell,
      windowsHide: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.stderr).not.toContain('Missing script');
    expect(result.stderr).not.toContain('Cannot find module');
    expect(result.status).toBe(5);

    const summary = JSON.parse(result.stdout) as {
      outcome: string;
      workflow_action: string;
    };
    expect(summary.outcome).toBe('incomplete');
    expect(summary.workflow_action).toBe('block');
  }, 30_000);
});
