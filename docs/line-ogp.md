# LINE共有とOGP（Supabase版）

カードをLINEで送ったときに、リンクのプレビュー（タイトル・説明・画像）を
正しく出すための仕組み。家族データ全体は公開しない。

## 共有フロー

1. 家族スペースでカードの共有ボタンを押すと、アプリがゲートウェイの
   `shareCard` アクション（要メンバーセッション）を呼ぶ。
2. ゲートウェイはカード単位のトークン（64桁hex）を発行し、その
   SHA-256ハッシュだけを `kondo_family_trial.share_tokens` に保存して、
   トークン本体をアプリに返す。ハッシュしか残らないので、DBが漏れても
   リンクは復元できない。
3. アプリは共有リンクとして
   `https://kondo-eight.vercel.app/api/share?t=<トークン>`
   をメッセージに入れる。
4. 共有ページは Vercel のサーバーレス関数（このリポジトリの
   `api/share.js`、プロジェクト `kondo`）が担う。トークンを受け取り、
   公開関数 `public.kondo_shared_card(token)` でそのカード1件だけを引く。
   - 置き場所が Vercel なのは、共有ページが正式な `text/html` で
     配信される必要があるため。Supabase Edge Function は共有ドメイン
     （*.supabase.co）では HTML が強制的に `text/plain` に落とされ、
     GAS の HtmlService は OGP タグがスクリプト内に埋め込まれて
     クローラーから読めない。どちらも実測で確認済み（2026-12-04）。
     Edge Function `share-card` と GAS の `share.gs`（デプロイ v25）は
     残置されているが未使用。
   - クローラー（LINEなど）には、カードのタイトル・種別・カテゴリ・
     ラベル・画像から組み立てたOGP付きHTMLを返す。
   - 人のブラウザは、アプリ本体
     `https://yumemayu.github.io/kondo/#card=<payload>` へ即リダイレクト
     され、従来どおり「共有カードを保存」フローで開く。
5. トークンが無効・カード削除済みの場合は404ページを返す。

## プライバシー

- 公開関数が返すのは、共有されたカードの公開項目
  （title / url / type / category / labels / imageUrl）だけ。
  投票・コメント・他のカード・メンバー情報は一切出ない。
- 非公開画像（`https://kondo-storage.invalid/` 参照）のカードは
  og:image を付けない。
- トークンに期限はない。カードを削除すると外部キー連動でトークンも
  消える。個別に無効化したい場合は `share_tokens` の該当行を削除する。

## preview Edge Function

リンク追加時のメタデータ取得もSupabase側に移した
（旧Apps Scriptの `preview` アクションの置き換え）。

- `POST {url}` : 許可ホスト制・リダイレクト追跡・文字コード判定
  （EUC-JP / Shift_JIS）を含むOGP抽出。失敗時は `{imageUrl: ""}`。
- `POST {image}` : 編集画面で使える公式カバー画像2点だけを許可し、
  バイト列をbase64で返す。アプリはそれをゲートウェイの
  `storeImage {data}` に渡す。
- どちらのモードも `apikey` ヘッダー（publishable key）が必須。

## デプロイ

- 関数ソース: `supabase/functions/preview/index.ts`,
  `supabase/functions/share-card/index.ts`
- スキーマ追加: `share_tokens` テーブル、`shareCard` ゲートウェイアクション、
  `public.kondo_shared_card(text)`（anon実行可、トークン必須）
