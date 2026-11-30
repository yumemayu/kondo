# 家族スペースのカード削除

稼働中の Apps Script を基準に、以下の変更を適用します。

1. `snapshot_` の返り値に `supportsCardDeletion:true` を追加します。
2. `dispatch_` のアクション許可リストに `'deleteCard'` を追加します。
3. 同じ関数で、認証とカード ID の検証を通過し、`prior` を取得した直後に次の処理を入れます。

```js
  if (action === 'deleteCard') {
    if (!member.owner) fail_('owner_required');
    if (!prior) return snapshot_(records,member);
    if (prior.version !== input.version) fail_('card_changed');
    sheet.deleteRow(record.row);
    return snapshot_(records.filter(entry => entry !== record),member);
  }
```

既存のウェブアプリのデプロイを新しいバージョンに更新し、同じ URL を維持します。初期化は不要です。オーナーでカードの「編集」から削除を確認し、ほかの端末で再読み込みして消えていることを確認します。参加者の画面には削除ボタンが出ません。
