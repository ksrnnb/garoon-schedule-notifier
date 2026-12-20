// package.json と public/manifest.json の version を揃えて上げる。
// 使い方: pnpm bump <major|minor|patch>
//
// トップレベルの "version" 行だけを文字列置換し、他の整形は変えない。
// main にマージされると release.yml がこの version でストアに提出し、タグを打つ。

import { readFileSync, writeFileSync } from 'node:fs';

const level = process.argv[2];
if (!['major', 'minor', 'patch'].includes(level)) {
  console.error('usage: pnpm bump <major|minor|patch>');
  process.exit(1);
}

const files = ['../package.json', '../public/manifest.json'].map(
  p => new URL(p, import.meta.url),
);
const versionLine = /^( {2}"version": )"(\d+)\.(\d+)\.(\d+)"/m;

const sources = files.map(f => readFileSync(f, 'utf8'));
const versions = sources.map((src, i) => {
  const m = src.match(versionLine);
  if (!m) {
    console.error(`${files[i].pathname}: version が x.y.z 形式で見つかりません`);
    process.exit(1);
  }
  return m.slice(2, 5).map(Number);
});

const [current, other] = versions.map(v => v.join('.'));
if (current !== other) {
  console.error(
    `package.json (${current}) と manifest.json (${other}) の version が一致しません`,
  );
  process.exit(1);
}

let [major, minor, patch] = versions[0];
if (level === 'major') [major, minor, patch] = [major + 1, 0, 0];
if (level === 'minor') [minor, patch] = [minor + 1, 0];
if (level === 'patch') patch += 1;
const next = `${major}.${minor}.${patch}`;

files.forEach((f, i) =>
  writeFileSync(f, sources[i].replace(versionLine, `$1"${next}"`)),
);
console.log(`${current} -> ${next}`);
