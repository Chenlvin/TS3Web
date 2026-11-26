/**
 * TeamSpeak 文本有两类。
 *
 * 聊天消息使用简化的 BBCode。
 * 欢迎消息和服务器公告可以包含 HTML，
 * 例如换行标签、粗体标签、实体和字面转义序列。
 *
 * 两类消息都以纯文本显示，保留链接地址和换行。
 * 标签和实体在显示前统一处理。
 */
function stripBbcode(input: string): string {
  return input
    .replace(/\[URL=([^\]]+)\](.*?)\[\/URL\]/gi, "$2（$1）")
    .replace(/\[URL\](.*?)\[\/URL\]/gi, "$1")
    .replace(/\[(\/?)(B|I|U|S|COLOR[^\]]*|SIZE[^\]]*|CENTER|LEFT|RIGHT)\]/gi, "");
}

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

export function formatTeamspeakText(input: string | undefined): string {
  if (!input) return "";
  return stripBbcode(input).replace(/\r\n?/g, "\n").trim();
}

/**
 * 欢迎消息和服务器公告额外支持 HTML 和字面换行序列，
 * 因为管理员常把这类内容粘贴到服务器设置。
 */
export function formatServerMessage(input: string | undefined): string {
  if (!input) return "";
  let text = input
    // 处理服务器设置中直接输入的转义序列。
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\r\n?/g, "\n");

  text = text
    // 先处理块级 HTML 的换行，再去掉标签。
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9]*(\s[^>]*)?\/?>/g, "");

  text = stripBbcode(decodeEntities(text));
  // 段落间最多保留一个空行。
  return text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
}
