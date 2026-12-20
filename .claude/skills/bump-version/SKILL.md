---
name: bump-version
description: package.json と public/manifest.json の version を上げるリリース PR を作る。「バージョンを上げて」「リリースしたい」「patch/minor/major を出して」などと頼まれたときに使う。
---

# バージョンを上げるリリース PR を作る

このリポジトリのリリースは「version を上げる PR を main にマージする」ことで始まる。
マージされると `.github/workflows/release.yml` が、その version のタグがまだ無ければ
ビルド → Chrome Web Store へ提出 → タグ作成 まで自動で行う。

この skill の仕事は **version を上げる PR を作るところまで**。次のことはしない。

- PR をマージしない（マージ = ストアへの提出なので、人が判断する）
- タグを手で作らない（タグは release.yml だけが作る）
- version を上げる以外の変更を同じ PR に混ぜない

## 手順

### 1. 前提を確認する

- `git status --porcelain` が空であること。未コミットの変更があれば止めてユーザーに聞く。
- `git fetch origin --tags` で最新の main とタグを取る。

### 2. 上げる桁を決める

ユーザーが major / minor / patch を指定していればそれを使う。

指定が無ければ、前回のリリースからの変更を見て提案し、ユーザーに確認してから進む。

```sh
last=$(git describe --tags --abbrev=0 origin/main)
git log --oneline "$last..origin/main"
```

目安:

- **patch**: バグ修正、依存の更新、内部のリファクタリングだけ
- **minor**: ユーザーに見える機能の追加・変更がある
- **major**: 設定の互換性が壊れるなど、利用者に対応を求める変更がある

`$last..origin/main` にコミットが 1 つも無ければ、リリースする変更が無いのでユーザーに伝えて止める。

### 3. version を上げてブランチを作る

```sh
git switch --detach origin/main
pnpm bump <major|minor|patch>        # 例: 0.1.3 -> 0.1.4
version=$(jq -r .version package.json)
git switch -c "release/$version"
git diff                             # package.json と manifest.json の version 行だけが変わっていること
```

`git diff` に version 行以外の差分があれば止めてユーザーに聞く。

### 4. コミットして PR を出す

コミットメッセージは `バージョンを <version> に上げる`。

```sh
git commit -am "バージョンを $version に上げる"
git push -u origin "release/$version"
```

PR は次の形で作る。

- タイトル: `<version> をリリースする`
- 本文:
  - `<前の version> → <version> (<桁>)`
  - 前回のタグからの変更（手順 2 の `git log` の結果。マージコミットは除いて、PR 単位で箇条書きにする）
  - 「マージすると release.yml が Chrome Web Store に提出し、タグ `<version>` を打ちます」

### 5. 報告する

PR の URL と、上げた version を伝える。マージはユーザーが行う。
