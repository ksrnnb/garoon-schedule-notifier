# Garoon Schedule Notifier

サイボウズ株式会社のグループウェア Garoon の予定通知を強化する Chrome 拡張機能（Manifest V3）です。デスクトップ通知と通知音で予定を見逃さず、ツールバーのポップアップから今日の予定を確認でき、ツールバーアイコンには次の予定の開始時刻が表示されます。

## このプロジェクトについて

これは作者個人のサイドプロジェクトです。サイボウズの**公式製品ではありません**。本リポジトリの内容はすべて作者個人の成果物および見解であり、サイボウズの見解を示すものではありません。

「Garoon」はサイボウズ株式会社の登録商標です。本拡張機能が連携する対象を説明するためにのみ名称を使用しています。

## 対応環境

サイボウズの**クラウド版 Garoon（`*.cybozu.com`）のみ**を対象としています。オンプレミス版 Garoon はサポートしていません。

## 機能

- 予定の開始前にデスクトップ通知する（任意で通知音を設定可能）
- ツールバーアイコンのバッジに、今日の次の予定の開始時刻を表示
- ツールバーのポップアップに今日の予定を一覧表示（終日予定や、終了済み・進行中・未開始の状態を区別）

## 開発

本プロジェクトは [pnpm](https://pnpm.io/)（`pnpm@10.33.0`）と webpack（`ts-loader` および `sass-loader`）を使用しています。

```sh
pnpm install
pnpm build:dev   # 開発ビルド（dist/ に出力）
pnpm build       # 本番ビルド（NODE_ENV=production）+ scripts/zip.sh で archive.zip を生成
pnpm start       # webpack --watch（ファイル変更を監視）
pnpm icons       # src/icon/bell.svg から sharp で PNG アイコンを再生成
```

## リリース

Chrome Web Store への提出は GitHub Actions（`.github/workflows/release.yml`）で自動化しています。

1. `pnpm bump <major|minor|patch>` で `package.json` と `manifest.json` の version を上げ、PR を作る（Claude Code では「リリースしたい」と頼むか `/bump-version` を実行すると、前回のリリースからの変更を見て上げる桁を提案し、PR の作成まで行います）
2. PR を main にマージすると、その version のタグがまだ無ければ、ビルド → Chrome Web Store へのアップロードと審査への提出 → タグと GitHub Release の作成までが自動で行われる
3. 審査を通過すると自動で公開される

タグと GitHub Release は手で作りません。これらは「その version を提出した」記録で、Release ワークフローだけが作ります。Release には提出した `archive.zip` が添付されます。

途中で失敗したときは、Actions で失敗したジョブを再実行するか、Release ワークフローを main で手動実行してください。タグが既にある version は提出しないので、何度実行しても二重には提出されません。

## 謝辞

本プロジェクトは Shinya Kamiaka 氏による [kamiaka/garoon-chrome-extension](https://github.com/kamiaka/garoon-chrome-extension)（MIT License）を出発点としており、そこから大幅に改変したものです。詳細は [LICENSE](./LICENSE) を参照してください。

## アイコン

ポップアップで使用しているアイコンは、[Lucide](https://lucide.dev/) を [ISC License](https://lucide.dev/license) のもとで利用しています。

## ライセンス

MIT License のもとで公開しています。詳細は [LICENSE](./LICENSE) を参照してください。
