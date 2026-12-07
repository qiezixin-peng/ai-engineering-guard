import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../../src/config/schema-validator.js';
import { currentPlatform } from '../../src/domain/hash.js';
import { EXIT_CODES, type GateDecision, type SuiteRunResult } from '../../src/domain/types.js';
import { mapGateToExitCode } from '../../src/gate/gate-engine.js';

const BIN_PATH = path.join(PACKAGE_ROOT, 'bin', 'aeg.js');
const DIST_CLI_PATH = path.join(PACKAGE_ROOT, 'dist', 'cli', 'index.js');
const tempDirs: string[] = [];

function createGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'aeg-exit-test@example.com'], {
    cwd: dir,
    windowsHide: true,
  });
  execFileSync('git', ['config', 'user.name', 'AEG Exit Test'], {
    cwd: dir,
    windowsHide: true,
  });
  return dir;
}

function setupRepoWithGuard(params: {
  prefix: string;
  configYaml: string;
  modulesYaml: string;
  testsYaml: string;
  files: Record<string, string>;
}): string {
  const dir = createGitRepo(params.prefix);
  fs.mkdirSync(path.join(dir, '.engineering-guard'), { recursive: true });
  for (const [relPath, content] of Object.entries(params.files)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content);
  }
  fs.writeFileSync(path.join(dir, '.engineering-guard/config.yaml'), params.configYaml);
  fs.writeFileSync(path.join(dir, '.engineering-guard/modules.yaml'), params.modulesYaml);
  fs.writeFileSync(path.join(dir, '.engineering-guard/tests.yaml'), params.testsYaml);
  fs.writeFileSync(path.join(dir, '.gitignore'), '.aeg/\n');
  execFileSync('git', ['add', '-A'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'baseline'], { cwd: dir, windowsHide: true });
  return dir;
}

function runAegSubprocess(
  args: string[],
  cwd: string,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [BIN_PATH, ...args, '--cwd', cwd], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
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

describe('CLI Exit Code 5 (incomplete treated as failure)', () => {
  it('defines EXIT_CODES.INCOMPLETE_BLOCKED as 5 and maps blocked incomplete gates to non-zero exit code 5', () => {
    expect(EXIT_CODES.INCOMPLETE_BLOCKED).toBe(5);
    expect(EXIT_CODES.INCOMPLETE_BLOCKED).not.toBe(EXIT_CODES.OK);

    const blockedIncompleteGate: GateDecision = {
      outcome: 'incomplete',
      workflowAction: 'block',
      policy: 'local',
      reasons: [
        {
          code: 'incomplete_evidence',
          severity: 'blocking',
          message: 'Affected module has no test coverage declared.',
          evidenceRefs: ['plan:unknowns'],
        },
      ],
      requiredActions: ['Resolve missing coverage before proceeding.'],
      evidenceRefs: ['plan:unknowns'],
    };
    const results: SuiteRunResult[] = [];
    const exitCode = mapGateToExitCode(blockedIncompleteGate, results);

    expect(exitCode).toBe(5);
    expect(exitCode).not.toBe(0);
  });

  it('exits subprocess with code 5 (failure) when tests.yaml lacks coverage for an affected module', () => {
    const dir = setupRepoWithGuard({
      prefix: 'aeg-exit5-uncovered-',
      files: {
        'src/covered/index.ts': 'export const covered = 1;\n',
        'src/uncovered/index.ts': 'export const uncovered = 1;\n',
      },
      configYaml: `schema_version: 1
project:
  name: exit5-uncovered
  languages: [typescript]
  baseline_ref: main
gates:
  local:
    block_on: [test_failure, invalid_config, incomplete]
`,
      modulesYaml: `schema_version: 1
modules:
  covered:
    paths: [src/covered/**]
    depends_on: []
  uncovered:
    paths: [src/uncovered/**]
    depends_on: []
`,
      testsYaml: `schema_version: 1
suites:
  covered-unit:
    framework: command
    command:
      executable: node
      args: [-e, "process.exit(0)"]
      cwd: .
    covers: [covered]
    level: unit
regressions: []
`,
    });

    // Modify the uncovered module so required coverage is incomplete
    fs.writeFileSync(path.join(dir, 'src/uncovered/index.ts'), 'export const uncovered = 2;\n');

    const res = runAegSubprocess(['check', '--format', 'agent-summary'], dir);
    expect(res.status).toBe(5);
    expect(res.status).not.toBe(0);

    const summary = JSON.parse(res.stdout);
    expect(summary.outcome).toBe('incomplete');
    expect(summary.workflow_action).toBe('block');
    expect(summary.agent_action.required).toBe(true);
    expect(summary.unknowns.some((u: string) => u.includes('uncovered'))).toBe(true);
  });

  it('exits subprocess with code 5 (failure) when a required suite is configured for another platform', () => {
    const otherPlatform = currentPlatform() === 'macos' ? 'linux' : 'macos';
    const dir = setupRepoWithGuard({
      prefix: 'aeg-exit5-platform-',
      files: {
        'src/core/index.ts': 'export const core = 1;\n',
      },
      configYaml: `schema_version: 1
project:
  name: exit5-platform
  languages: [typescript]
  baseline_ref: main
gates:
  local:
    block_on: [test_failure, invalid_config, incomplete]
`,
      modulesYaml: `schema_version: 1
modules:
  core:
    paths: [src/core/**]
    depends_on: []
`,
      testsYaml: `schema_version: 1
suites:
  core-other-os:
    framework: command
    command:
      executable: node
      args: [-e, "process.exit(0)"]
      cwd: .
    covers: [core]
    level: unit
    platforms: [${otherPlatform}]
regressions: []
`,
    });

    fs.writeFileSync(path.join(dir, 'src/core/index.ts'), 'export const core = 2;\n');

    const res = runAegSubprocess(['check', '--format', 'agent-summary'], dir);
    expect(res.status).toBe(5);
    expect(res.status).not.toBe(0);

    const summary = JSON.parse(res.stdout);
    expect(summary.outcome).toBe('incomplete');
    expect(summary.workflow_action).toBe('block');
    expect(summary.tests.blocked).toBe(1);
    expect(summary.agent_action.required).toBe(true);
  });

  it('exits subprocess with code 5 (failure) on aeg gate when impact confidence falls below minimum_confidence', () => {
    const dir = setupRepoWithGuard({
      prefix: 'aeg-exit5-confidence-',
      files: {
        'src/core/index.ts': 'export const core = 1;\n',
      },
      configYaml: `schema_version: 1
project:
  name: exit5-confidence
  languages: [typescript]
  baseline_ref: main
analysis:
  default_mode: fast
  minimum_confidence: 1
gates:
  pull-request:
    block_on: [test_failure, L4_unknown, invalid_config, policy_relaxation, incomplete]
`,
      modulesYaml: `schema_version: 1
modules:
  core:
    paths: [src/core/**]
    depends_on: []
`,
      testsYaml: `schema_version: 1
suites:
  core-unit:
    framework: command
    command:
      executable: node
      args: [-e, "process.exit(0)"]
      cwd: .
    covers: [core]
    level: unit
regressions: []
`,
    });

    fs.writeFileSync(path.join(dir, 'src/core/index.ts'), 'export const core = 2;\n');

    const res = runAegSubprocess(['gate', '--policy', 'pull-request', '--format', 'agent-summary'], dir);
    expect(res.status).toBe(5);
    expect(res.status).not.toBe(0);

    const summary = JSON.parse(res.stdout);
    expect(summary.outcome).toBe('incomplete');
    expect(summary.workflow_action).toBe('block');
    expect(summary.agent_action.required).toBe(true);
  });
});
