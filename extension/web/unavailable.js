const reasons = new Map([
  ["restricted", "浏览器没有向句标开放此页面。浏览器内部页和扩展商店会限制扩展读取。请在普通网页上再次点击句标。"],
  ["browser", "浏览器禁止扩展读取内部页面。请在普通网页上再次点击句标。"],
  ["store", "浏览器禁止扩展读取扩展商店页面。请在其它网页上再次点击句标。"],
  ["file", "句标网页翻译目前支持 HTTP 和 HTTPS 网页。本地文件需要单独的访问权限。"],
  ["pdf", "PDF 查看器没有可供网页翻译读取的正文段落。可在原文的 HTML 网页上使用句标。"]
]);
const reason = reasons.get(new URLSearchParams(location.search).get("reason"));
if (reason) document.getElementById("reason").textContent = reason;
