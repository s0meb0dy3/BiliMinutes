// 默认头像：没有真实照片时，用「数字 + 彩色圆」的 SVG 头像（纯前端生成，不占存储）。
const AVATAR_SIZE = 128;

export function initialAvatar(label, seed = label) {
  const colors = ["#7249df", "#257977", "#98602f", "#505bb4", "#9c5077", "#476a9b", "#805491"];
  let hash = 0;
  for (const char of String(seed ?? "")) hash = (hash * 31 + char.codePointAt(0)) % 997;
  const numeric = Number(seed);
  const color = colors[(Number.isInteger(numeric) ? numeric : hash) % colors.length];
  const text = String(label ?? "").trim() || "?";
  const fontSize = text.length >= 3 ? 52 : text.length === 2 ? 62 : 72;
  const center = AVATAR_SIZE / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}">` +
    `<circle cx="${center}" cy="${center}" r="${center}" fill="${color}"/>` +
    `<text x="${center}" y="${center}" dy="0.35em" text-anchor="middle" ` +
    `font-family="PingFang SC,sans-serif" font-size="${fontSize}" fill="#ffffff">${escapeXml(text)}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function escapeXml(text) {
  return text.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
}
