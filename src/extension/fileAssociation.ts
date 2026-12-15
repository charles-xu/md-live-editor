/**
 * Resolve how Windows would open a file, so we can start the program directly.
 *
 * ── 为什么要解析关联，而不是硬编码 WINWORD ──
 *
 * 交给 `rundll32 url.dll,FileProtocolHandler` 实测要 **4.8 秒**才见到 Word 进程；
 * 直接起关联里的那个 exe 只要 **1.8~2.4 秒**。慢的那部分不在我们的代码里——是
 * Shell 交接链路本身的开销。
 *
 * 但硬编码 `WINWORD.EXE` 是错的：别的用户可能用 WPS / LibreOffice，Store 版 Word
 * 还在 `WindowsApps` 沙箱里。所以按**用户自己的关联**解析，谁关联就用谁。
 *
 * ── 解析链路（都是 Windows 官方行为）────────────────────────────────────
 *
 *   HKCU\...\FileExts\<ext>\UserChoice  → ProgId   （用户显式选过的，优先级最高）
 *   HKCR\<ext> 默认值                    → ProgId   （没显式选过时的回落）
 *   HKCR\<ProgId>\shell\open\command     → 命令行   （可含 %1 / %u 占位符与环境变量）
 *
 * 读不到任何一层就返回 null，由调用方退回 `rundll32`——那条路一直有效，只是慢。
 *
 * ── 为什么丢掉 `%u` 参数 ────────────────────────────────────────────────
 *
 * 本机关联是 `"…\WINWORD.EXE" /n "%1" /o "%u"`，实测带 `/o "%u"` 要 2660ms，
 * 只留 `/n "%1"` 是 1789ms。`%u` 是「URL 形式」，而我们要打开的是本地路径，`%1`
 * 已经把它给全了。剩下的 `%u` 只是让 Shell 多做一次转换。
 *
 * 只丢 `%u`（及其前面孤立的前缀开关），**不动 `%1`**：那是一个真实参数位，删了
 * 就打不开文件。任何无法安全解析的情况一律返回 null，绝不猜。
 */
import { execFile } from 'node:child_process';

export interface ResolvedOpen {
  exe: string;
  args: string[];
}

/** 一次 `reg query`；读不到返回 null（键不存在、值不存在、非 REG_SZ 都算读不到）。 */
function regQuery(key: string, value: string | null): Promise<string | null> {
  return new Promise(resolve => {
    const args = value ? ['query', key, '/v', value] : ['query', key, '/ve'];
    execFile('reg.exe', args, { windowsHide: true }, (error, stdout) => {
      if (error || !stdout) {
        resolve(null);
        return;
      }
      // 只认值行：键名行里也有文本，按 `REG_SZ` 锚定最稳。
      const match = stdout.match(/^\s+(?:\(默认\)|\S+)\s+REG_SZ\s+(.+)$/m);
      resolve(match ? match[1].trim() : null);
    });
  });
}

/** `%SystemRoot%` 这类环境变量在命令行里很常见，必须展开才能 spawn。 */
function expandEnv(text: string): string {
  return text.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole);
}

/**
 * 把关联命令行拆成 `{ exe, args }`。
 *
 * 命令行形状是 `"C:\…\X.EXE" /n "%1" /o "%u"`：第一段是 exe（可能带引号也可能不带），
 * 后面是按空白切分的参数（引号内的空格不算分隔符）。`%1` 换成文件路径，`%u` 整个丢掉。
 *
 * 导出是为了让 `node --test` 能钉住各种形状——这个仓库在「打开器命令形状」上已经
 * 出过两次 bug（cmd 的 `\"`、explorer 的逗号），形状值得单独测。
 */
export function parseOpenCommand(command: string, target: string): ResolvedOpen | null {
  const expanded = expandEnv(command).trim();
  if (!expanded) return null;

  let exe: string;
  let rest: string;
  if (expanded.startsWith('"')) {
    const end = expanded.indexOf('"', 1);
    if (end < 0) return null;
    exe = expanded.slice(1, end);
    rest = expanded.slice(end + 1);
  } else {
    const space = expanded.indexOf(' ');
    exe = space < 0 ? expanded : expanded.slice(0, space);
    rest = space < 0 ? '' : expanded.slice(space);
  }
  if (!exe) return null;

  const tokens = rest.match(/"[^"]*"|\S+/g) ?? [];
  // 先展开再把 `%u` 连同紧邻的开关一起丢掉。分两遍是因为 `/o` 与 `"%u"` 是两个 token，
  // 但只有它们**相邻**时才是一组（`/o "%u"`）；单独的 `%u` 直接丢。
  const cleaned: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const raw = tokens[i];
    const bare = raw.replace(/^"|"$/g, '');
    if (/%u/i.test(bare)) {
      // `/o` 这种「专门喂给 %u 的开关」也一起丢掉，否则程序会收到一个悬空参数。
      if (cleaned.length > 0 && /^\/[a-z]$/i.test(cleaned[cleaned.length - 1])) {
        cleaned.pop();
      }
      continue;
    }
    cleaned.push(raw);
  }

  const args = cleaned.map(token => {
    const bare = token.replace(/^"|"$/g, '');
    return bare === '%1' || bare === '%L' ? target : expandEnv(bare);
  });
  // 命令行没有文件占位符（少数关联把文件写死在参数里）：补上，否则打不开。
  if (!args.includes(target)) args.push(target);

  return { exe, args };
}

/**
 * 解析某个扩展名的打开命令。读不到关联时返回 null，由调用方退回 `rundll32`。
 *
 * 结果由调用方缓存：同一会话里关联不会变，而每次解析要两三次 `reg.exe`（异步约
 * 63ms）。这里不做缓存，是为了让测试能干净地验证每一层回落。
 */
export async function resolveOpenCommand(ext: string, target: string): Promise<ResolvedOpen | null> {
  if (process.platform !== 'win32') return null;
  const key = ext.startsWith('.') ? ext : `.${ext}`;

  let progId: string | null = null;
  try {
    progId = await regQuery(
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${key}\\UserChoice`,
      'ProgId'
    );
  } catch {
    progId = null;
  }
  if (!progId) {
    progId = await regQuery(`HKCR\\${key}`, null);
  }
  if (!progId) return null;

  const command = await regQuery(`HKCR\\${progId}\\shell\\open\\command`, null);
  if (!command) return null;

  return parseOpenCommand(command, target);
}