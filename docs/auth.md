# 家族スペースのログイン（Supabase Auth）

家族スペースのログインは Supabase Auth のマジックリンク方式。
データの置き場所は Supabase（ゲートウェイ RPC `kondo_family_trial_request`）で、
ログインだけを Auth に寄せている。

## サインインの流れ

1. 家族ダイアログでメールアドレスを入れて「ログインリンクを送る」を押す。
   アプリは `POST /auth/v1/otp`（`create_user: true`、
   `options.emailRedirectTo = https://yumemayu.github.io/kondo/`）を呼ぶ。
2. 届いたメールのリンクを開くと、Supabase の verify を経てアプリに戻り、
   URL フラグメント（`#access_token=...&refresh_token=...&type=magiclink`）
   にセッションが入る。
3. アプリは起動直後、ハッシュルーティング（`#card=` など）より先に
   フラグメントを検出してセッションを `localStorage`
   （キー `kondo-supabase-auth:<GAS_ENDPOINT>`）に保存し、
   `history.replaceState` で URL から消す。
4. 以後のゲートウェイ呼び出しは、有効な Auth セッションがあれば
   アクセストークン（JWT）を Bearer に載せ、なければ従来の端末セッション
   （`kondo-gas-session:` キー）にフォールバックする。期限切れ時は
   refresh_token で自動更新。

## 端末セッションとの連携（linkAccount）

- 旧来の端末セッションで参加中の端末がメールリンクで戻ってくると、
  両方の資格情報がそろうその瞬間にゲートウェイの `linkAccount` が
  メンバーレコードへ `auth_user_id` / `email` を記録する。
- 連携済みメンバーは、別の端末でもメールリンクだけで参加状態を復元できる。
- 連携していない Auth ユーザーには家族データは一切返らない
  （state は memberId=null、書き込みは membership_required）。

## 招待（acceptInvite）

- 招待リンク（`#family=<code>`）を開いた状態でリンク送信を押すと、
  招待コードを sessionStorage（`kondo-pending-invite`）に退避する。
  メールリンクで戻ったときに `#family=` ハッシュとして復元され、
  ニックネーム入力 →「招待を承認する」が JWT 付きで `acceptInvite` を呼ぶ。
- 招待の意味論（24時間・1回限り・上限30人）は従来の join と同じ。

## コード入力にしなかった理由

当初はメールで届く6桁コードを入力する方式で実装したが、無料プランでは
独自 SMTP を設定しない限り認証メールのテンプレートを編集できず、
標準テンプレートにはリンクしか含まれない（コードが届かない）。
Pro プラン／独自 SMTP を避けるため、リンク方式に切り替えた（2026-12-04）。
Auth の URL 設定は Site URL = `https://yumemayu.github.io/kondo/`、
Redirect URLs に `https://yumemayu.github.io/kondo/**` を登録済み。

## フォールバックとロールバック

- 旧来の端末セッション経路は削除していない。全員が連携するまでは
  今まで通り使える。
- アプリのロールバックは前コミットに戻すだけ。ゲートウェイ v2 は
  後方互換（`supabase/migration-auth-v2.sql`）。
