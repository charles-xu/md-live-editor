/**
 * 用系统默认程序打开本地文件。
 *
 * 刻意放在这里（无 `vscode` 依赖），这样 `node --test` 能直接钉住命令形状——
 * 「打开文件」这个 bug 两次都不是逻辑错，而是**命令形状**错。
 *
 * 为什么是 `rundll32 url.dll,FileProtocolHandler`：因为它是**真 exe**，
 * 路径作为独立 argv 交给 Node 自行加引号，中间没有任何 shell 解析这一跳。
 * 详见 `osOpenCommand` 的注释与 `test/openExternal.test.mjs` 的实测表。
 */
import { spawn } from 'node:child_process';

export interface OsOpener {
  cmd: string;
  args: string[];
}

/**
 * 构造「用系统默认程序打开这个路径」的命令行。
 *
 * ── 两次踩坑的完整记录（Windows 10 本机实测）─────────────────────────────
 *
 * 1) `vscode.env.openExternal(fileUri)` 对本地文件不可用。VS Code 主进程里
 *    `doOpenShellExternal` 是 **detach** 的，失败只以「An error occurred opening
 *    an external program」模态框出现，而且 `openExternal` **永远 resolve true**；
 *    交给 Electron shell 的又是百分号编码 URI。所以本地文件必须自己交给系统。
 *
 * 2) `cmd.exe /c start "" "<path>"` —— 看着对，**其实静默失败**，而且失败点不在
 *    `start`，在 Node→cmd 这一跳：Node 默认对 Windows 参数做转义，把 `"path"`
 *    变成 `\"path\"`；而 `cmd.exe` 的转义符是 `^`，**不认 `\"` 是引号**。于是
 *    cmd 把命令行拆错，`start` 根本没拿到路径。让 cmd 自己报命令行看得最清楚：
 *
 *        spawn('cmd.exe', ['/c','start','', '"C:\\...\\a.txt"'])
 *        %CMDCMDLINE% → cmd.exe /c start "" "\"C:\...\a.txt\""   ← cmd 不认的 \"
 *
 *    症状正是「没出错，也没打开，纯静默」：进程 spawn 成功、退出码没有信号，
 *    而 `openWithOs` 的判据只看 spawn 事件，于是连回退分支都不会走。
 *    `windowsVerbatimArguments: true` 也救不回来——那只是让 `\"` 原样出现在
 *    命令行上，cmd 依旧不认。（两条都实测过：0/3 与 0/3。）
 *
 * ── 选定形状与实测判据 ─────────────────────────────────────────────────
 * 判据用「.txt 关联到 notepad，数 notepad 进程」，与自制关联脚本无关（自制关联
 * 会引入它自己的 cmd 解析，曾给出 1/3、2/3 的假信号）。对抗性文件名 2 次/个：
 *
 *   打开器                        纯路径  有 空格 & (1)   a,b（逗号无空格）  a#b%c
 *   explorer.exe <纯路径>          2/2     2/2             **0/2**            2/2
 *   rundll32 url.dll,… <纯路径>    2/2     2/2             2/2                2/2
 *   powershell Start-Process       2/2     2/2             2/2                2/2
 *   powershell Invoke-Item         2/2     2/2             2/2                2/2
 *
 * `explorer.exe <纯路径>` 曾被上一版当作「实测可行」的解，但它在**逗号后没有空格**
 * 的路径上 3/3 失败（`explorer.exe` 用逗号分隔多个参数，`a,b.txt` 被当成两项）。
 * 导出文件名里逗号很常见（「导出结果,终稿.docx」），所以不用它。
 *
 * PowerShell 那两条也可靠，但**必须 await 到进程 close**（`open` 包源码里专门写了
 * 这条：PowerShell 要几百毫秒才跑 Start-Process，非 detached 的子进程会被 libuv
 * 的 job object 随父进程一起杀掉），而本函数的判据只看 spawn 事件，会把还没跑到
 * Start-Process 的 PowerShell 误判成成功。rundll32 立刻交接、立刻退出，形状最省心。
 *
 * 真实交付物复验：`.docx`（关联 Word）三种打开器都能拉起 WINWORD。
 */
export function osOpenCommand(filePath: string, platform: string = process.platform): OsOpener {
  if (platform === 'win32') {
    // 真 exe + 纯路径 + 路径作为独立 argv：全程没有 cmd 解析，也没有百分号编码。
    return { cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', filePath] };
  }
  if (platform === 'darwin') return { cmd: 'open', args: [filePath] };
  return { cmd: 'xdg-open', args: [filePath] };
}

/**
 * 交给系统打开，返回是否成功「发出」了请求。
 *
 * 判据只看 `spawn` 事件，**不看退出码**：`explorer.exe` 成功交接也返回非 0
 * （实测 status=1），`rundll32` 有返回 0 也有返回非 0 的情况。这是这个 API 能
 * 给出的最强信号。
 */
export function openWithOs(filePath: string): Promise<boolean> {
  const { cmd, args } = osOpenCommand(filePath);
  return new Promise<boolean>(resolve => {
    try {
      const child = spawn(cmd, args, {
        // detached + unref：打开的应用要活过扩展宿主的子进程表，
        // 也不能因为我们握着手柄而拖慢 VS Code 退出。
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => resolve(false));
      child.on('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
