# VoxCut MCP 設計

## M1 の使い方

VoxCut を起動してプロジェクトを開き、左の **VOICEVOX** で話者とスタイルを選び、**VVトラックを追加** を押す。空き位置をダブルクリックするとそのフレームに、トラックの **VV** を押すと再生位置に入力欄が開く。日本語の変換を確定してから Enter で合成、Esc で取り消す。既存のセリフはダブルクリックで編集できる。合成結果が次の音声と重なる場合は入力を保持し、セリフの短縮またはクリップの移動を促す。

### ローカル MCP を接続する

1. デスクトップ版のテスト対象プロジェクトを開き、VOICEVOX パネルの下部にある **ローカルMCPを有効化** を押す。
2. Node.js 22 が使える MCP クライアントに次の stdio サーバーを登録する。別のフォルダーに置いた場合はスクリプトの絶対パスを合わせる。
3. 作業を終えたら **MCPを切断** を押す。プロジェクトを閉じると接続も終了する。

```json
{
  "mcpServers": {
    "voxcut": {
      "command": "node",
      "args": ["Z:/VoxCut/scripts/voxcut-mcp.mjs"]
    }
  }
}
```

接続は初期状態で無効。有効にすると、同じユーザーのローカルクライアントが現在のプロジェクトのセリフやトラックを読み取り、音声を追加できる。接続先はループバック限定で、起動時の認証情報はアプリのローカルデータディレクトリに置く。クライアントの設定ファイルにトークンを転記する必要はない。

### セリフを追加する手順

1. `project_get_state({})` または `timeline_get({})` から `projectId`、`session`、`revision` を取得する。トラックの `styleId` で VV トラックの話者スタイルを確認できる。
2. `vv_add_dialogue` に上記の3項目と `text`（1〜2,000文字）、`startTime`（秒）を渡す。任意の `trackId` は書き込み可能な VV トラックを指定する。未指定なら空きのある VV トラックを探し、必要な場合は新規作成する。`styleId` で話者スタイルを上書きできる。
3. 戻った `jobId` を `vv_get_job` に渡す。`pending` は合成中、`done` は追加済み、`failed` は失敗を示す。成功時に `clipId`、`trackId`、実測の `duration`（秒）を返す。合成中のジョブは1件、履歴は直近100件まで保持する。
4. 編集の前に最新の状態を読み直す。合成中にタイムラインの変更や切断が起きた場合は生成結果を破棄する。接続が途中で切れた場合は、タイムラインを取得して追加済みか確認する。UI の Undo で追加を取り消せる。

## 接続と責務

M1では起動中のデスクトップアプリに接続するローカル MCP サーバーを実装する。MCP クライアントとは stdio で通信し、アプリとの通信は Rust 側のローカル接続に限定する。接続先とセッション認証情報は VoxCut が実行時に発行する。接続先が存在しない場合は、アプリを起動する必要があることを明示する。

現在の編集状態は React/Zustand の `projectStore` と `timelineStore` が所有する。MCP 操作は Tauri 側の受信処理からアプリの編集処理へ渡し、完了結果を応答する。Rust の MCP 受信処理がプロジェクトファイルを直接書き換えると、手動編集・Undo・保存との競合が生じるため、アプリの状態管理を通す。

## 編集操作の共有

UI と MCP は同じ編集関数を使用する。既存の `src/core/history/commands/` にある `AddTrackCommand`、`AddClipCommand`、`MoveClipCommand`、`TrimClipCommand`、`SplitClipCommand`、`RippleDeleteCommand` などを再利用し、変更は `useHistoryStore.getState().execute(command)` で反映する。新しい VV クリップの操作も同じ構造で追加する。

メディアの追加は既存の配置処理とメディア登録を使用する。保存は `projectStore.saveCurrentProject()` の検証済み結果を利用する。再生位置は `PlaybackClock`、プレビュー画像は既存のシーン評価・レンダリング経路を使用する。

既存の UI 用コマンド登録にはメニューの表示条件や選択状態が含まれる。MCP の操作は明示されたトラック・クリップ ID を使い、選択状態や UI の座標への依存を減らす。

## 状態取得と変更の競合

`project_get_state` はプロジェクト ID、現在のタイムラインのリビジョン、トラック一覧、クリップ一覧、素材 ID、再生位置、キャンバス寸法、フレームレートを返す。フレームや音声データは一覧に含めず、専用のプレビュー取得・音声合成操作で扱う。

編集時にはプロジェクト ID と期待するリビジョンを指定する。既存の `timelineStore.epoch` はプロジェクト読み込みでリセットされるため、プロジェクトセッション識別子と組み合わせて扱う。別のプロジェクトを開いた場合や手動操作で状態が変わった場合は最新状態の再取得を促す。時間は内部のタイムライン表現に合わせて秒で受け渡し、フレーム位置の整合性は既存の時間処理で確保する。

複数編集は `beginTransaction()` / `commitTransaction()` / `rollbackTransaction()` を利用して、可能な範囲で一括 Undo できる単位にする。操作の妥当性を事前確認し、途中で失敗した場合は編集トランザクションを戻す。音声合成やレンダリングなど時間のかかる処理はジョブ ID で状態を追跡し、トランザクション中に待ち続けない。古い合成結果が新しいセリフを上書きしないように、クリップと要求時のリビジョンを照合する。

## マイルストーン別のツール

| 段階 | ツール候補 |
| --- | --- |
| M1 | `project_get_state`, `timeline_get`, `vv_add_dialogue`, `vv_get_job` |
| M2 | `vv_update_dialogue`, `vv_set_voice`, `timeline_move_clip`, `timeline_trim_clip`, `timeline_split_clip`, `history_undo`, `history_redo` |
| M3 | `project_save`, `captions_get`, `captions_update`, `preview_get_frame`, `export_start`, `export_get_status` |
| M4 | `character_set_pose`, `character_set_expression`, `shape_add`, `animation_set` |
| M5 | `timeline_apply_batch`, 台本の一括配置、プレビューと再編集を含む制作ワークフロー |

具体的な入力スキーマとエラー形式は各段階の実装時に確定する。M1 の検証では、同じセリフ追加を UI と MCP から行った場合のプロジェクト・タイムライン状態、Undo・保存結果が一致することを確認する。
