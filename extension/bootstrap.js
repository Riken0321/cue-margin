void import(chrome.runtime.getURL("watch/controller.js"))
  .then(({ start }) => start())
  .catch(() => console.warn("句标无法启动。请重新加载扩展，然后刷新 YouTube 页面。"));
