import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

async function run(args: string[]) {
  const proc = Bun.spawn(['wsl.exe', ...args], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  const [out, code] = await Promise.all([
    new Response(proc.stdout).bytes(),
    proc.exited,
    new Response(proc.stderr).bytes(),
  ]);
  return { code, out };
}

function decode(bytes: Uint8Array): string {
  const pairs = Math.floor(bytes.length / 2);
  let oddZeros = 0;
  for (let i = 1; i < pairs * 2; i += 2) {
    if (bytes[i] === 0) oddZeros++;
  }
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (pairs > 0 && oddZeros * 2 >= pairs);
  return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8')
    .decode(bytes)
    .replaceAll('\u0000', '')
    .replaceAll('\r\n', '\n');
}

async function captureList(option: '--verbose' | '--quiet') {
  const list = await run(['--list', option]);
  if (list.code !== 0) {
    throw new Error(`wsl.exe --list ${option} exited with code ${list.code}`);
  }
  const lines = decode(list.out)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length <= (option === '--verbose' ? 1 : 0)) {
    throw new Error(`wsl.exe --list ${option} returned no distro names`);
  }
  return { ...list, lines };
}

const help = await run(['--help']);
// WSL can print valid help even when its exit status is non-zero.
if (help.out.length === 0) {
  console.error('wsl.exe --help returned no stdout');
  process.exit(1);
}
const helpText = decode(help.out);
const listVerbose = await captureList('--verbose');
const listQuiet = await captureList('--quiet');
writeFileSync(join(import.meta.dir, 'wsl-list-quiet.bin'), listQuiet.out);

console.log(
  JSON.stringify(
    {
      helpExit: help.code,
      hasExecFlag: /(^|\s)--exec\b/m.test(helpText),
      hasCdFlag: /(^|\s)--cd\b/m.test(helpText),
      listVerboseExit: listVerbose.code,
      listVerboseHeadHex: Buffer.from(listVerbose.out.subarray(0, 32)).toString('hex'),
      listQuietExit: listQuiet.code,
      listQuietHeadHex: Buffer.from(listQuiet.out.subarray(0, 32)).toString('hex'),
      distros: listQuiet.lines,
    },
    null,
    2,
  ),
);
console.log('--- wsl.exe --help ---');
console.log(helpText);
