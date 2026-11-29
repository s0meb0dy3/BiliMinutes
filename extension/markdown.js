// Markdown 渲染（自写精简版）：先转义 HTML 防注入，再处理常见语法。
// 支持：标题、列表、表格、粗体/斜体、行内代码。图片/链接暂不支持。
export function renderMarkdown(text) {
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  // 把 "| a | b |" 切成 ["a","b"]
  const cells = line => line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map(s => s.trim());
  // 表格分隔行，如 |---|---| 或 |:--|--:|
  const isSeparator = line => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);

  const lines = text.split("\n");
  let html = "";
  let inList = false;
  const flushList = () => { if (inList) { html += "</ul>"; inList = false; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 列表项
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(li[1])}</li>`;
      continue;
    }

    // 表格：当前行含 "|"，且下一行是分隔行
    if (line.includes("|") && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      flushList();
      html += "<table><thead><tr>";
      for (const h of cells(line)) html += `<th>${inline(h)}</th>`;
      html += "</tr></thead><tbody>";
      i += 2; // 跳过表头行和分隔行
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        html += "<tr>";
        for (const c of cells(lines[i])) html += `<td>${inline(c)}</td>`;
        html += "</tr>";
        i++;
      }
      html += "</tbody></table>";
      i--; // 抵消外层 for 的 i++
      continue;
    }

    flushList();

    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      html += `<h${level}>${inline(h[2])}</h${level}>`;
    } else if (line.trim() !== "") {
      html += `<p>${inline(line)}</p>`;
    }
  }
  flushList();
  return html;
}
