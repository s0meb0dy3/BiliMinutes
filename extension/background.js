// 点击扩展图标时打开侧栏。
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// 本地扩展与正式版并排安装时，用橙色标记区分。
const label = chrome.runtime.getManifest().name.split(' ')[2];
if (label) {
  chrome.action.setBadgeBackgroundColor({ color: '#e56a18' });
  chrome.action.setBadgeText({ text: label });
}
