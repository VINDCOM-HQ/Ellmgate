import type { DesktopMessages } from "./en"

export const messages = {
  "desktop.menubar.app.checkUpdates": "アップデートを確認…",
  "desktop.menubar.app.reloadInterface": "画面を再読み込み",
  "desktop.menubar.app.restart": "Ellmgate を再起動",

  "desktop.notice.updatesManaged": "アップデートは IT 部門が管理しています",
  "desktop.notice.updatesManagedDetail":
    "Ellmgate のアップデートは組織の IT 部門が管理しています。最新バージョンについては管理者にお問い合わせください。",

  "desktop.dialog.chooseFolder": "フォルダーを指定",
  "desktop.dialog.chooseFile": "ファイルを指定",
  "desktop.dialog.chooseSaveLocation": "保存先を選択",

  "desktop.menubar.file.title": "ファイル",
  "desktop.menubar.file.startSession": "セッションを開始",
  "desktop.menubar.file.openProject": "プロジェクトを開く…",
  "desktop.menubar.file.browseShared": "共有セッションを参照…",

  "desktop.menubar.edit.title": "編集",

  "desktop.menubar.view.title": "表示",
  "desktop.menubar.view.sidebar": "サイドバーの表示/非表示",
  "desktop.menubar.view.filePanel": "ファイルパネルの表示/非表示",
  "desktop.menubar.view.goBack": "戻る",
  "desktop.menubar.view.goForward": "進む",
  "desktop.menubar.view.sessionAbove": "上のセッションを選択",
  "desktop.menubar.view.sessionBelow": "下のセッションを選択",

  "desktop.menubar.help.title": "ヘルプ",
  "desktop.menubar.help.userGuide": "Ellmgate ユーザーガイド",
  "desktop.menubar.help.discussions": "コミュニティディスカッション",
  "desktop.menubar.help.suggest": "改善を提案",
  "desktop.menubar.help.reportProblem": "問題を報告",
  "desktop.window.minimize": "最小化",
  "desktop.window.maximize": "最大化",
  "desktop.window.restore": "元に戻す (縮小)",
  "desktop.window.close": "閉じる",
} satisfies Partial<DesktopMessages>
