/**
 * 提交前自查：spec 第 4.3 节「提交前自查」与第 7 节提交清单里能自动验的部分（2026-11-06 提交准备时加）。
 * 用法：npm run presubmit（在 Kiro 里也可以用 /presubmit，见 .kiro/steering/presubmit.md）。
 * 只读不改：每一条打印 PASS / FAIL，有 FAIL 时退出码为 1。
 * 自动验不了的（仓库是否公开、视频时长、Devpost 表单）由 /presubmit 逐条问人。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

interface Result {
  readonly name: string;
  readonly pass: boolean;
  readonly detail: string;
}
const results: Result[] = [];
const check = (name: string, pass: boolean, detail: string): void => {
  results.push({ name, pass, detail });
};
const read = (rel: string): string | null => {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
};
const entriesOf = (rel: string): string[] => {
  const p = join(root, rel);
  return existsSync(p) && statSync(p).isDirectory() ? readdirSync(p).filter((f) => !f.startsWith('.')) : [];
};

// ① .kiro 三样都在（官方要求仓库根目录有 /.kiro）
for (const sub of ['specs', 'steering', 'hooks']) {
  const n = entriesOf(`.kiro/${sub}`).length;
  check(`.kiro/${sub} 有内容 has content`, n > 0, `${n} 项 entries`);
}

// ② .kiro 没被 .gitignore 忽略（官方明示：忽略掉直接取消资格）。git check-ignore 退出码：0 = 被忽略，1 = 没被忽略
const probes = ['.kiro', '.kiro/specs', '.kiro/steering', '.kiro/hooks', '.kiro/steering/math-conventions.md'];
const ignored: string[] = [];
let gitError = '';
for (const p of probes) {
  try {
    execFileSync('git', ['check-ignore', '-q', p], { cwd: root, stdio: 'ignore' });
    ignored.push(p);
  } catch (e) {
    const status = (e as { status?: number | null }).status;
    if (status !== 1) gitError = `git check-ignore 出错 failed (status ${String(status)})`;
  }
}
check(
  '.kiro 没被 .gitignore 忽略 .kiro is not git-ignored',
  !gitError && ignored.length === 0,
  gitError || (ignored.length ? `被忽略 ignored: ${ignored.join(', ')}` : `${probes.length} 个路径都没被忽略 none of ${probes.length} paths ignored`),
);

// ③ LICENSE 是 MIT，有版权行
const license = read('LICENSE');
const copyright = license?.match(/^Copyright \(c\) \d{4} \S.*$/m)?.[0];
check(
  'LICENSE 是 MIT 且有版权行 MIT license with a copyright line',
  !!license && /^MIT License/m.test(license) && !!copyright,
  license ? (copyright ?? '没有版权行 no copyright line') : '缺 LICENSE missing',
);

// ④ README：没有待填项，有在线试玩与视频链接，仓库内链接都指得到
const readme = read('README.md');
if (!readme) {
  check('README.md 存在 exists', false, '缺 missing');
} else {
  const todos = readme.match(/TODO[\w-]*/g) ?? [];
  check('README 没有待填项 no TODO left', todos.length === 0, todos.length ? todos.join(', ') : '无 none');
  const links = [...readme.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? '');
  const web = links.filter((l) => /^https?:\/\//.test(l));
  const live = web.find((l) => /\.github\.io\b/.test(l));
  check('README 有在线试玩链接 live demo link', !!live, live ?? '没有 github.io 链接 no github.io link');
  const video = web.find((l) => /(youtube\.com|youtu\.be)\//.test(l));
  check('README 有演示视频链接 demo video link', !!video, video ?? '没有 YouTube 链接 no YouTube link');
  // 待填的链接（TODO-…）上面已经报过，这里不再算成「找不到的文件」
  const local = links.filter((l) => l && !l.startsWith('TODO') && !/^[a-z][a-z0-9+.-]*:/i.test(l) && !l.startsWith('#'));
  const missing = local.filter((l) => !existsSync(join(root, decodeURIComponent(l.split('#')[0] ?? ''))));
  check(
    'README 的仓库内链接都指得到 local links resolve',
    missing.length === 0,
    missing.length ? `找不到 missing: ${missing.join(', ')}` : `${local.length} 个都在 all ${local.length} present`,
  );
}

// ⑤ GitHub Pages：有部署工作流，构建用相对路径（站点在 /<仓库名>/ 下）
check('有部署工作流 deploy workflow', existsSync(join(root, '.github/workflows/deploy.yml')), '.github/workflows/deploy.yml');
const viteConfig = read('vite.config.ts');
check(
  '构建用相对路径 relative base for GitHub Pages',
  !!viteConfig && /base:\s*['"]\.\/['"]/.test(viteConfig),
  "vite.config.ts → base: './'",
);

for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`);
  console.log(`      ${r.detail}`);
}
const failed = results.filter((r) => !r.pass);
console.log(`\n总计：${results.length - failed.length}/${results.length} 通过 passed`);
if (failed.length > 0) {
  console.log('还有没过的项，先补齐再提交 Fix the FAIL items before submitting.');
  process.exitCode = 1;
}
