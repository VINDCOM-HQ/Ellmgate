import type { DesktopMessages } from "./en"

export const messages = {
  "desktop.menubar.app.checkUpdates": "检查更新…",
  "desktop.menubar.app.reloadInterface": "重新加载界面",
  "desktop.menubar.app.restart": "重新启动 Ellmgate",

  "desktop.notice.updatesManaged": "更新由 IT 部门管理",
  "desktop.notice.updatesManagedDetail": "Ellmgate 的更新由贵组织的 IT 部门管理。请向管理员获取最新版本。",

  "desktop.dialog.chooseFolder": "指定文件夹",
  "desktop.dialog.chooseFile": "指定文件",
  "desktop.dialog.chooseSaveLocation": "选择保存位置",

  "desktop.menubar.file.title": "文件",
  "desktop.menubar.file.startSession": "开始会话",
  "desktop.menubar.file.openProject": "打开项目…",
  "desktop.menubar.file.browseShared": "浏览共享会话…",

  "desktop.menubar.edit.title": "编辑",

  "desktop.menubar.view.title": "视图",
  "desktop.menubar.view.sidebar": "显示/隐藏侧边栏",
  "desktop.menubar.view.filePanel": "显示/隐藏文件面板",
  "desktop.menubar.view.goBack": "后退",
  "desktop.menubar.view.goForward": "前进",
  "desktop.menubar.view.sessionAbove": "选择上方的会话",
  "desktop.menubar.view.sessionBelow": "选择下方的会话",

  "desktop.menubar.help.title": "帮助",
  "desktop.menubar.help.userGuide": "Ellmgate 用户指南",
  "desktop.menubar.help.discussions": "社区讨论",
  "desktop.menubar.help.suggest": "提出改进建议",
  "desktop.menubar.help.reportProblem": "报告问题",
  "desktop.window.minimize": "最小化",
  "desktop.window.maximize": "最大化",
  "desktop.window.restore": "向下还原",
  "desktop.window.close": "关闭",
} satisfies Partial<DesktopMessages>
