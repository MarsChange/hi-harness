// Keep navigation-only and read-only calls single-step. Only the launch verb,
// exact app and second operation from a current human request can promote it.
// The model can use task directly for other languages or less regular wording.
export function navigationGoal(request: string | undefined, app: string) {
  if (
    !request ||
    request.length > 4096 ||
    /[\r\n`<>?？]|禁止|不要|别|只需|仅需|只打开|不许|如果|怎么|如何|\b(?:only|don't|not|never|if|how)\b/iu.test(
      request,
    )
  )
    return;
  const text = request.trim();
  const launch =
    /^(?:(?:请|麻烦)?(?:你)?(?:帮我)?(?:打开|启动|恢复|切换到)(?:一下|下)?|(?:please\s+)?(?:open|launch|restore|switch to)\s+)\s*/iu.exec(
      text,
    );
  if (!launch) return;
  const rest = text.slice(launch[0].length);
  if (!app || rest.slice(0, app.length).toLowerCase() !== app.toLowerCase()) return;
  const next = rest.slice(app.length);
  if (!/^(?:[\s,，。;；]+|然后|并|再)/u.test(next)) return;
  const operation = next
    .replace(/^[\s,，。;；]+/u, '')
    .replace(/^(?:然后|再|并且|并|and\s+then\s+|and\s+|then\s+)\s*/iu, '');
  if (
    /^(?:搜索|查找|找到|滚动|滑动|点击|输入|计算|算一下|给.{1,80}?(?:发送|发一句|发消息)|(?:search|find|scroll|click|type|calculate|send)\b)/iu.test(
      operation,
    )
  )
    return text;
}
