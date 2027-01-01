import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Project tests and model-written code are untrusted. They run only in a container made here. */
export class SandboxError extends Error {}

const limits = { seconds: 60, memory: '1g', processes: 256, output: 8 * 1024 * 1024 };
const reportPath = '/tmp/report.xml';
// Options that make each test program write its results where the container prints them.
const reporters = {
  python: command => [...command, '-p', 'no:cacheprovider', '--junitxml=' + reportPath],
  node: ([program, flag, ...files]) => [program, flag, '--test-reporter=junit', '--test-reporter-destination=' + reportPath,
    '--test-reporter=spec', '--test-reporter-destination=stdout', ...files],
};

/** The engine's client never sees the caller's environment, which can hold provider keys. */
function engineEnvironment() {
  const names = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'CONTAINER_HOST'];
  return Object.fromEntries(names.filter(name => process.env[name]).map(name => [name, process.env[name]]));
}

function execute(program, args, { input, seconds = 30, onTimeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: engineEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] });
    const output = { stdout: [], stderr: [] };
    let bytes = 0;
    let stopped = null;
    const stop = reason => {
      stopped ??= reason;
      onTimeout?.();
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('timeout'), seconds * 1000);
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', chunk => {
        bytes += chunk.length;
        if (bytes > limits.output) stop('output limit');
        else output[name].push(chunk);
      });
    }
    child.stdin.on('error', () => {}); // The container may exit before it reads everything.
    child.stdin.end(input);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', status => {
      clearTimeout(timer);
      resolve({ status, stopped, stdout: Buffer.concat(output.stdout).toString(), stderr: Buffer.concat(output.stderr).toString() });
    });
  });
}

/** Find a working container engine, or refuse. There is no unsandboxed fallback. */
export async function findEngine(run = execute) {
  for (const engine of ['docker', 'podman']) {
    const answer = await run(engine, ['info']).catch(() => null);
    if (answer?.status === 0) return engine;
  }
  throw new SandboxError('Neither docker nor podman works here. Repository and model code never runs outside a container.');
}

function image(language) {
  const dockerfile = readFileSync(new URL(`./images/${language}.Dockerfile`, import.meta.url));
  return { dockerfile, tag: `patchling-benchmark-${language}:${createHash('sha256').update(dockerfile).digest('hex').slice(0, 12)}` };
}

/** Build the image from its Dockerfile alone. No folder is sent to the engine. */
export async function buildImage(engine, language) {
  const { dockerfile, tag } = image(language);
  if ((await execute(engine, ['image', 'inspect', tag])).status === 0) return tag;
  const built = await execute(engine, ['build', '--quiet', '--tag', tag, '-'], { input: dockerfile, seconds: 600 });
  if (built.status !== 0) throw new SandboxError(`Cannot build ${tag}: ${built.stderr.slice(-1000)}`);
  return tag;
}

/** No network, no mounts, no capabilities, no root user. Files arrive on stdin and leave with the container. */
export function containerArguments(language, name, script, args = []) {
  const proxies = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'NO_PROXY', 'ALL_PROXY'].flatMap(key => [key, key.toLowerCase()]);
  return ['run', '--rm', '--interactive', '--pull', 'never', '--name', name, '--network', 'none', '--read-only',
    '--tmpfs', '/work:rw,exec,nosuid,nodev,size=128m,mode=1777', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    '--workdir', '/work', '--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', String(limits.processes), '--memory', limits.memory, '--memory-swap', limits.memory, '--cpus', '2',
    '--log-driver', 'none', '--hostname', 'sandbox',
    // The engine copies proxy settings, which can hold a password, from its own configuration unless they are set.
    ...proxies.flatMap(key => ['--env', key + '=']),
    '--env', 'HOME=/tmp', '--env', 'PYTHONDONTWRITEBYTECODE=1',
    '--entrypoint', '/bin/sh', image(language).tag, '-c', script, 'sh', ...args];
}

async function inContainer(engine, language, script, args, input, seconds) {
  const name = 'patchling-benchmark-' + randomUUID();
  const kill = () => { spawn(engine, ['kill', name], { env: engineEnvironment(), stdio: 'ignore' }).on('error', () => {}); };
  const result = await execute(engine, containerArguments(language, name, script, args), { input, seconds, onTimeout: kill });
  // 125 is the engine's own failure, such as a missing image. It says nothing about the code.
  if (result.status === 125) throw new SandboxError(`${engine} could not start the container: ${result.stderr.slice(-500)}`);
  return result;
}

/** Look at the isolation from the inside before any untrusted code runs. */
export async function probe(engine, language) {
  const script = 'id -u; echo ---; ls /sys/class/net; echo ---; cut -d" " -f2 /proc/mounts; echo ---; env; echo ---; '
    + 'touch /etc/probe 2>/dev/null && echo writable; ls -d /home/*/.ssh /root/.ssh 2>/dev/null; true';
  const { status, stdout, stderr } = await inContainer(engine, language, script, [], '', 120);
  const problems = probeProblems(stdout);
  if (status !== 0 || problems.length) throw new SandboxError(`The container is not isolated: ${problems.join(', ') || stderr.slice(-500)}`);
}

export function probeProblems(output) {
  const [user, interfaces, mounts, environment, rest] = output.split('---\n').map(part => part.split('\n').filter(Boolean));
  const problems = [];
  if (user?.[0] !== '65534') problems.push('unexpected user');
  // Tunnel devices without an address exist in every network namespace on some kernels.
  if (!interfaces || interfaces.some(name => !/^(lo|tunl0|sit0|ip6tnl0|gre0|gretap0|erspan0|ip_vti0|ip6_vti0|ip6gre0)$/.test(name))) problems.push('network interface');
  const expected = /^(\/|\/work|\/tmp|\/(proc|sys|dev)(\/.*)?|\/etc\/(resolv\.conf|hostname|hosts)|\/run\/(\.containerenv|secrets))$/;
  if (!mounts || mounts.some(path => !expected.test(path))) problems.push('host folder');
  const secret = (environment ?? []).filter(line => /KEY|TOKEN|SECRET|PASSWORD/i.test(line.split('=')[0]) && !/^GPG_KEY=/.test(line));
  if (!environment || secret.length) problems.push('secret in the environment');
  if (!rest || rest.length) problems.push('writable or private files');
  return problems;
}

/** A tar archive that holds plain files only. */
export function tar(files) {
  const blocks = [];
  for (const [path, { content, executable }] of files) {
    const bytes = Buffer.from(content);
    let prefix = '', name = path;
    while (Buffer.byteLength(name) > 100) {
      const slash = name.indexOf('/');
      if (slash < 0) throw new Error(`Path is too long: ${path}`);
      prefix = path.slice(0, path.length - name.length + slash);
      name = name.slice(slash + 1);
    }
    if (Buffer.byteLength(prefix) > 155) throw new Error(`Path is too long: ${path}`);
    const header = Buffer.alloc(512);
    const number = (value, length) => value.toString(8).padStart(length - 1, '0') + '\0';
    header.write(name, 0);
    header.write(executable ? '0000755\0' : '0000644\0', 100);
    header.write('0177776\0' + '0177776\0' + number(bytes.length, 12) + number(0, 12) + ' '.repeat(8) + '0', 108);
    header.write('ustar\0' + '00', 257);
    header.write(prefix, 345);
    header.write(number(header.reduce((sum, byte) => sum + byte, 0), 7) + ' ', 148);
    blocks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#10': '\n', '#9': '\t', '#13': '\r' };
const unescape = text => text.replace(/&(#?\w+);/g, (all, name) => entities[name] ?? all);

/**
 * Names of the tests that passed and failed in a JUnit report from pytest or node:test.
 * Model-written code can forge this file, and it is read outside the container. So the pattern takes linear time,
 * and a report whose test names add up to more than the output limit counts as empty.
 */
export function readReport(xml) {
  const passed = [], failed = [], suites = [''];
  let test = null, size = 0;
  const finish = () => {
    if (test && !test.skipped) (test.failed ? failed : passed).push(test.name);
    test = null;
  };
  for (const [, close, tag, text] of xml.matchAll(/<(\/?)(testsuite|testcase|failure|error|skipped)\b([^<>"]*(?:"[^"]*"[^<>"]*){0,99})>/g)) {
    const empty = text.endsWith('/');
    const attribute = key => unescape(new RegExp(`\\b${key}="([^"]*)"`).exec(text)?.[1] ?? '');
    if (tag === 'testsuite') {
      const name = attribute('name');
      if (close) suites.pop();
      else if (!empty) suites.push((suites.at(-1) ?? '') + (name === 'pytest' ? '' : name + ' > '));
    } else if (tag === 'testcase') {
      if (close) { finish(); continue; }
      const scope = attribute('classname');
      test = { name: (scope && scope !== 'test' ? scope + ' > ' : suites.at(-1) ?? '') + attribute('name'), failed: false, skipped: false };
      size += test.name.length;
      if (size > limits.output) return { passed: [], failed: [] };
      if (empty) finish();
    } else if (test && !close) {
      test[tag === 'skipped' ? 'skipped' : 'failed'] = true;
    }
  }
  return { passed: passed.sort(), failed: failed.sort() };
}

/**
 * Run a task's tests on a file tree.
 * @returns {Promise<{ exit: number | null, stopped: string | null, passed: string[], failed: string[], log: string, ms: number }>}
 */
export async function runTests(engine, task, files) {
  const command = reporters[task.language](task.command);
  // The report goes to stdout alone. What the tests print goes to stderr, cut to the end.
  // Test programs can turn the time limit into an ordinary exit status, so the script measures the time itself.
  // Status 125 from the tests becomes 1, because 125 would look like a failure of the engine and end the run.
  const script = `tar -x -f - || exit 125; start=$(date +%s); timeout -k 5 ${limits.seconds} "$@" >/tmp/log 2>&1; code=$?; `
    + `[ $(($(date +%s) - start)) -lt ${limits.seconds} ] || code=124; [ $code -ne 125 ] || code=1; tail -c 4000 /tmp/log >&2; cat ${reportPath} 2>/dev/null; exit $code`;
  const started = performance.now();
  const environment = Object.entries(task.environment ?? {}).map(([key, value]) => `${key}=${value}`);
  const result = await inContainer(engine, task.language, script, ['env', ...environment, ...command], tar(files), limits.seconds + 120);
  return {
    exit: result.status, stopped: result.stopped ?? (result.status === 124 ? 'timeout' : null),
    ...readReport(result.stdout), log: result.stderr, ms: Math.round(performance.now() - started),
  };
}
