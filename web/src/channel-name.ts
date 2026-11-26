/**
 * TeamSpeak 管理员可在分组标题和分隔项前加上
 * [spacerN]、[cspacerN] 或 [csspacerN]。
 * 桌面客户端去掉标记后居中显示，空标题留白。
 *
 * 可加入的房间也可能带这些标记，
 * 例如 [csspacer0]<<< 大厅 >>>。
 * 因此只把剩余名称不含文字或数字的频道视为纯分隔项。
 */
const SPACER_PREFIX = /^\[c?s*pacer\d*\]/i;

export function channelDisplayName(name: string): string {
  const stripped = name.replace(SPACER_PREFIX, "").trim();
  return stripped.length > 0 ? stripped : name;
}

export function isPureSeparatorName(name: string): boolean {
  const text = name.replace(SPACER_PREFIX, "").trim();
  if (text.length === 0) return true;
  return !/[\p{L}\p{N}]/u.test(text);
}
