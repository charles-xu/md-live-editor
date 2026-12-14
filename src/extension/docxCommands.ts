/**
 * DOCX export commands: template registry + export pipeline, driven by the
 * bundled docx pipeline scripts (resources/docx-pipeline/, resolved via
 * `findSkillScripts` which prefers the in-package location).
 *
 * Three rules this file exists to respect:
 *
 * 1. NEVER resolve the target document from `window.activeTextEditor`. With a
 *    custom editor open that is `undefined` (measured), which made the export
 *    silently do nothing - the exact complaint this command exists to answer.
 *    Resolution order: explicit argument -> active tab -> active text editor.
 *
 * 2. Every exit path must tell the user what happened and WHERE the file went.
 *    A silent success is indistinguishable from a silent failure.
 *
 * 3. Choices are remembered so repeat exports need no wizard, but the remembered
 *    path is still announced with the output location.
 */
import * as vscode from 'vscode';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildExtractStyleArgs, buildMd2DocxArgs, checkFurniture, compareCounts, defaultOutputPath,
  findSkillScripts, listTemplates, mergeTemplateLibraries, parseExportReport, parseTemplateKey,
  shadowedTemplateNames, templateKey, validateTemplateName,
  type ExportReport, type TemplateInfo,
} from './docxCore';
import {
  globalTemplateFolder,
  projectTemplateFolder,
  DEFAULT_TEMPLATE_FOLDER,
  type TemplateScope,
} from './templateLocations';
import { applyNumbering, numberedScratchPath, type NumberingMode } from './numbering';
import { openWithOs } from './openExternal';
import type {
  ExportBlocker,
  ExportDialogMessage,
  ExportDialogState,
  ExportNewTemplateDraft,
  HostToWebview,
} from '../shared/protocol';

/** The provider half the dialog needs: push to a live view, receive its messages. */
export interface ExportDialogChannel {
  postToLiveView(uri: vscode.Uri, message: HostToWebview): boolean;
  setExportDialogHandler(
    handler: (document: vscode.TextDocument, post: (message: HostToWebview) => void, message: ExportDialogMessage) => Promise<void> | void
  ): void;
  ensureLiveView(uri: vscode.Uri): Promise<boolean>;
}

export interface DocxSettings {
  skillPath: string;
  /** Global library: shared by every project. New templates default here. */
  globalTemplateFolder: string;
  /** Workspace library; null when no folder is open. */
  projectTemplateFolder: string | null;
  /** Default template key (`scope:name`); the dialog can override it. */
  defaultTemplate: string;
  toc: boolean;
  /** 目录层级；`0` = 没设过 → 用模板档案里的 `toc.depth`。 */
  tocDepth: number;
  /**
   * 页面尺寸；`''` = 没设过 → **让模板说话**（不选模板时才落到 A4）。
   *
   * 为什么默认值是空串而不是 `'a4'`：`get()` 会把「用户选了 a4」和「没人动过、默认就是
   * a4」压成同一个值，于是调用方只能无条件传 `--page=a4`，反过来把模板档案里的页面
   * 设置盖掉。空串 = 未设置，是整套版式设置共用的哨兵值（margins / tocDepth / 字体字号同此）。
   */
  page: 'a4' | 'letter' | '';
  margins: string;
  /**
   * 正文字体与字号：**覆盖**模板档案里的同名值（空 / 0 = 不覆盖）。
   *
   * 为什么是覆盖而不是「档案没写才用」：档案里的 fontEastAsia / sizeHalfPt 永远有值
   * （抽取时就兜底），「档案没写才用设置」对这些字段是空转。详见 README §5.2 与
   * lib/style-override.mjs 的说明。
   */
  bodyFontEastAsia: string;
  bodyFontLatin: string;
  headingFontEastAsia: string;
  /** 正文字号（半磅）：21=五号、24=小四；0 = 不覆盖。 */
  bodySizeHalfPt: number;
  /**
   * Default check state of the dialog's 章节自动编码 box. There is no `ask`
   * value: it had no implementation and behaved exactly like `auto`.
   */
  numbering: 'off' | 'auto';
  /** The extension install location; the bundled docx pipeline lives under it. */
  extensionUriFsPath: string;
}

export function readSettings(
  documentUri?: vscode.Uri,
  extensionUri?: vscode.Uri,
  globalStorageUri?: vscode.Uri,
): DocxSettings {
  const cfg = vscode.workspace.getConfiguration('mdLive.docx');
  const anchor = documentUri ?? vscode.window.activeTextEditor?.document.uri;
  const base = anchor ? vscode.workspace.getWorkspaceFolder(anchor) : undefined;
  // 两套模板库：
  //   - 全局库（globalStorage 下）= 所有项目共享，新建模板默认落这里；
  //   - 项目库（工作区里的 .mdlive/templates）= 跟仓库进 git，供团队共用。
  // 旧设置 mdLive.docx.templateFolder 仍是「项目库」的目录名，保持兼容。
  const projectFolder = cfg.get<string>('templateFolder', DEFAULT_TEMPLATE_FOLDER);
  const globalFolder = cfg.get<string>('globalTemplateFolder', '');
  return {
    skillPath: cfg.get<string>('skillPath', ''),
    globalTemplateFolder: globalTemplateFolder(globalStorageUri?.fsPath, globalFolder),
    projectTemplateFolder: projectTemplateFolder(projectFolder, base?.uri.fsPath),
    defaultTemplate: cfg.get<string>('defaultTemplate', ''),
    toc: cfg.get<boolean>('toc', false),
    tocDepth: cfg.get<number>('tocDepth', 0),
    // ⚠️ 所有「版式」设置统一口径：**空串 / 0 = 没设过**，一律不传给管线。
    //
    // package.json 里这些项的 default 就是空串 / 0（不是 a4 / 3 这种真值）。这是刻意的：
    // 若默认值是真值，get() 读到的永远非空，调用方只能无条件传参，就会盖掉模板档案
    // —— 这正是 page 曾经默认 a4 时的 bug。用「空 = 未设置」这一个机制贯穿全部，
    // 不再需要 inspect() 区分「用户设成了 a4」与「默认是 a4」（默认已经不是 a4 了）。
    //
    // 判定与传参见 docxCore.buildMd2DocxArgs；不变量测试在 test/docxCore.test.mjs。
    page: cfg.get<string>('page', '') as DocxSettings['page'],
    margins: cfg.get<string>('margins', ''),
    bodyFontEastAsia: cfg.get<string>('bodyFontEastAsia', ''),
    bodyFontLatin: cfg.get<string>('bodyFontLatin', ''),
    headingFontEastAsia: cfg.get<string>('headingFontEastAsia', ''),
    bodySizeHalfPt: cfg.get<number>('bodySizeHalfPt', 0),
    numbering: cfg.get<DocxSettings['numbering']>('numbering', 'auto'),
    extensionUriFsPath: extensionUri?.fsPath ?? '',
  };
}


/**
 * 模板库读盘：分别列出两套库，再合成对话框看到的那一份清单。
 *
 * **同名时项目库优先**：项目库里的模板是给这个仓库写的，跟着文档一起走；
 * 机器上那份全局模板只是「没更具体的东西时」的后备。合并顺序因此也是项目在前。
 *
 * 为什么不落 `os.tmpdir()`（见 templateLocations.ts 的长注释）：Windows 会清
 * TEMP，模板连同 `.page` sidecar（页眉页脚背景）会一起无声消失。
 */
function readTemplateLibraries(settings: DocxSettings): {
  global: TemplateInfo[];
  project: TemplateInfo[];
  merged: TemplateInfo[];
  shadowed: string[];
} {
  const fsProbe = {
    existsSync: (p: string) => fs.existsSync(p),
    readdir: (p: string) => fs.readdirSync(p),
    stat: (p: string) => fs.statSync(p),
  };
  const global = listTemplates(settings.globalTemplateFolder, fsProbe, 'global');
  const project = settings.projectTemplateFolder
    ? listTemplates(settings.projectTemplateFolder, fsProbe, 'project')
    : [];
  return {
    global,
    project,
    merged: mergeTemplateLibraries(global, project),
    shadowed: shadowedTemplateNames(global, project),
  };
}

/** Backwards-compatible view: just the merged list. */
function readTemplates(settings: DocxSettings): TemplateInfo[] {
  return readTemplateLibraries(settings).merged;
}

/** Folder a new template is written to for the given scope. */
function folderForScope(settings: DocxSettings, scope: TemplateScope): string | null {
  if (scope === 'project') return settings.projectTemplateFolder;
  return settings.globalTemplateFolder;
}

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** 子进程被我们杀掉了（中止或超时），不是自己退出的。 */
  killed?: boolean;
  timedOut?: boolean;
}

/**
 * Run a docx pipeline script through the host's own Node.
 *
 * `onStart` hands the caller the child so the dialog's 中止 can kill it. Without
 * that handle a wedged pandoc/Chrome run is unkillable and the dialog can only
 * sit there - which is what "是不是卡了" actually was.
 */
function runScript(args: string[], cwd?: string, onStart?: (kill: () => void) => void): Promise<RunResult> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let killed = false;
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    onStart?.(() => {
      killed = true;
      child.kill();
    });
    child.on('error', error => {
      onStart?.(() => {});
      resolve({ stdout, stderr: String(error), exitCode: -1 });
    });
    child.on('close', code => resolve({ stdout, stderr, exitCode: code ?? -1, killed }));
  });
}

/**
 * pandoc presence is probed silently by `pandocAvailable()` so the export dialog
 * can show the reason instead of a modal that blocks the menu.
 */
function pandocAvailable(): boolean {
  return spawnSync('pandoc', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0;
}

/**
 * Resolve the document to export.
 *
 * `window.activeTextEditor` is undefined whenever a custom editor is the active
 * tab, so the tab group is the primary source. Ignoring this is what made the
 * command appear to do nothing.
 */
function resolveDocument(explicit?: vscode.Uri | vscode.TextDocument): vscode.TextDocument | null {
  if (explicit && 'uri' in explicit) return explicit as vscode.TextDocument;

  const uri =
    (explicit as vscode.Uri | undefined) ??
    (vscode.window.tabGroups.all
      .flatMap(group => group.tabs)
      .find(tab => tab.isActive)?.input as { uri?: vscode.Uri } | undefined)?.uri ??
    vscode.window.activeTextEditor?.document.uri;

  if (!uri) return null;
  const key = uri.toString();
  return (
    vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === key) ?? null
  );
}

/**
 * Push the renderer's queued edits into the TextDocument, then save if dirty.
 * This is the SINGLE save point for export: `flush` is a pure renderer-drain
 * (provider.flush), and the actual TextDocument.save stays here so there cannot
 * be two places on the export path deciding when to save.
 */
async function flushAndSave(document: vscode.TextDocument, flush: (uri: vscode.Uri) => Promise<void>): Promise<void> {
  await flush(document.uri);
  if (document.isDirty) {
    const saved = await document.save();
    if (!saved) throw new Error('文档保存失败,无法导出');
  }
}

/**
 * Step 1 of 新建模板: the source DOCX.
 *
 * This one stays a native dialog - it is the OS file picker, centred on screen,
 * and a webview cannot browse the filesystem. The NAME is not asked here: it is
 * typed in the export dialog (see `ExportNewTemplateDraft`).
 */
async function pickTemplateSource(): Promise<string | null> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: '选择作为样板的 DOCX',
    filters: { 'Word 文档': ['docx'] },
  });
  return picked && picked.length > 0 ? picked[0].fsPath : null;
}

/** Prefill for the name field: the source file's stem. */
function suggestedTemplateName(sourceDocx: string): string {
  const stem = path.basename(sourceDocx, path.extname(sourceDocx));
  // The name becomes a file name, so a source called "报告(1).docx" would
  // otherwise prefill something the validator rejects.
  return validateTemplateName(stem) ? '模板' : stem;
}

/**
 * Step 2 of 新建模板: extract the style profile from a chosen DOCX.
 *
 * Returns the reason instead of throwing when it fails, because the dialog
 * shows that reason inline; the standalone command shows it as an error toast.
 */
async function createTemplateFromSource(
  settings: DocxSettings,
  sourceDocx: string,
  name: string,
  scope: TemplateScope
): Promise<{ template: TemplateInfo | null; error: string }> {
  const invalid = validateTemplateName(name);
  if (invalid) return { template: null, error: invalid };

  const folder = folderForScope(settings, scope);
  if (!folder) {
    return { template: null, error: '当前没有打开工作区，无法保存到项目模板库。请改用「全局」，或先打开一个文件夹。' };
  }
  // 同名模板的处理必须分两种：
  //   - 在**另一套库**里重名：合并清单只能显示一份，而**项目库优先**，所以
  //     写进全局库的同名模板永远轮不到 —— 等于创建一个看不见的文件，
  //     删除时也选不到它。直接拒绝，让用户改名。
  //   - 在**同一套库**里重名：那是覆盖，会连 `.page` sidecar 一起替换，必须问。
  const libraries = readTemplateLibraries(settings);
  const sameScope = (scope === 'global' ? libraries.global : libraries.project).find(
    template => template.name === name
  );
  const otherScope = (scope === 'global' ? libraries.project : libraries.global).find(
    template => template.name === name
  );
  // Only ONE direction is a problem: a new GLOBAL template whose name is taken
  // by a project one would never be listed (project wins the merge), so that
  // file would be invisible and undeletable. A new PROJECT template shadowing a
  // global one is exactly the intended precedence, so it is allowed.
  if (otherScope && otherScope.scope === 'project' && !sameScope) {
    // Writing into the global library while the project one already holds the
    // name is worse than it sounds: project wins the merge, so that global file
    // would never be listed or exportable.
    return {
      template: null,
      error: `已有项目模板「${name}」。项目库优先，写进全局库的同名模板不会被列出。请换个名字，或先删除原来那个。`,
    };
  }
  if (sameScope) {
    const confirm = await vscode.window.showWarningMessage(
      `模板「${name}」已存在，继续会覆盖它（含页眉页脚 sidecar）。`,
      { modal: true },
      '覆盖'
    );
    if (confirm !== '覆盖') return { template: null, error: '已取消：模板未被覆盖。' };
  }

  const scriptsDir = findSkillScripts(settings.skillPath, os.homedir(), { existsSync: p => fs.existsSync(p) }, settings.extensionUriFsPath)?.scriptsDir;
  if (!scriptsDir) return { template: null, error: '找不到 docx 管线脚本（resources/docx-pipeline），无法抽取模板。请重装扩展。' };

  await fs.promises.mkdir(folder, { recursive: true });
  const profileOut = path.join(folder, `${name}.style.json`);

  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `正在从 DOCX 抽取模板「${name}」（${scope === 'global' ? '全局' : '项目'}）…` },
    () => runScript(buildExtractStyleArgs({ scriptsDir, sourceDocx, profileOut }))
  );

  if (result.exitCode !== 0 || !fs.existsSync(profileOut)) {
    const detail = (result.stderr || result.stdout).slice(0, 400);
    return {
      template: null,
      error: result.killed
        ? '抽取已中止。'
        : `模板「${name}」创建失败。${detail}`,
    };
  }

  const hasFurniture = fs.existsSync(path.join(folder, `${name}.page`));
  const template = readTemplates(settings).find(item => item.name === name) ?? null;
  return {
    template,
    error: hasFurniture ? '' : '未检出页眉页脚（源 Word 里可能就没有）。',
  };
}

/**
 * The standalone command (palette / right-click a .docx): no dialog is open, so
 * the name AND the target library have to be asked natively. The export dialog
 * does not use this path.
 */
async function createTemplate(settings: DocxSettings): Promise<TemplateInfo | null> {
  const sourceDocx = await pickTemplateSource();
  if (!sourceDocx) return null;
  const scopePick = await vscode.window.showQuickPick(
    [
      { label: '全局模板库', description: '所有项目共享，推荐', scope: 'global' as TemplateScope },
      ...(settings.projectTemplateFolder
        ? [{ label: '项目模板库', description: '只属于当前工作区，可随仓库提交', scope: 'project' as TemplateScope }]
        : []),
    ],
    { placeHolder: '模板保存到哪？', ignoreFocusOut: true }
  );
  if (!scopePick) return null;
  const name = await vscode.window.showInputBox({
    prompt: `模板名称（保存到${scopePick.scope === 'global' ? '全局' : '项目'}库，会成为文件名，不能含路径分隔符）`,
    value: suggestedTemplateName(sourceDocx),
    ignoreFocusOut: true,
    validateInput: value => validateTemplateName(value),
  });
  if (!name) return null;
  const made = await createTemplateFromSource(settings, sourceDocx, name, scopePick.scope);
  if (!made.template) {
    void vscode.window.showErrorMessage(`Markdown Live: ${made.error}`);
    return null;
  }
  void vscode.window.showInformationMessage(
    `模板「${made.template.name}」已创建（${made.template.scope === 'global' ? '全局' : '项目'}）:${made.error ? made.error : '含页眉 / 页脚 / 背景。'}`
  );
  return made.template;
}

/**
 * Choose-then-delete, for the template-library command. The destructive part
 * lives in `removeTemplate` so the dialog and this path cannot drift apart.
 */
async function deleteTemplate(settings: DocxSettings): Promise<void> {
  const templates = readTemplates(settings);
  if (templates.length === 0) {
    void vscode.window.showInformationMessage('模板库还是空的。');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    templates.map(template => ({
      label: template.name,
      description: `${template.scope === 'global' ? '全局' : '项目'} · ${template.hasFurniture ? '含页眉 / 页脚 / 背景' : '无页眉页脚'}`,
      detail: template.profilePath,
      key: templateKey(template),
    })),
    { placeHolder: '要删除哪个模板?', ignoreFocusOut: true }
  );
  if (!picked) return;
  await removeTemplate(settings, picked.key);
}

interface Remembered {
  templateName: string | null;
  numbering: NumberingMode;
}

const REMEMBER_KEY = 'mdLive.docx.lastChoices';

/**
 * Open the exported file in whatever application owns `.docx`.
 *
 * `vscode.env.openExternal(fileUri)` CANNOT be used for local files, and the
 * reason is not visible from its signature. Read from VS Code's own main process
 * (`resources/app/out/mainImpl.js`):
 *
 *     async openExternal(e, t, r) {
 *       try { this.doOpenShellExternal(e, t) }   // <-- NOT awaited
 *       finally { ... }
 *       return true                              // <-- always true
 *     }
 *     doOpenShellExternal(e, t) {
 *       try { await shell.openExternal(t) }
 *       catch (r) { showMessageBox({ type: 'error',
 *         message: 'An error occurred opening an external program.', detail: r.message }) }
 *     }
 *
 * Three consequences, all of which bit us:
 *  1. The shell call is DETACHED, so its failure surfaces as a modal error dialog
 *     ("一个系统错误") that the caller can neither observe nor suppress.
 *  2. `openExternal` resolves `true` regardless, so checking its return value
 *     (our previous attempt at a fallback) could never detect the failure.
 *  3. Electron's shell receives the PERCENT-ENCODED URI. Measured on this
 *     machine: `explorer.exe file:///D:/%E4%BB%93...` opens nothing.
 *
 * There was a SECOND failure after that fix, which is why this now goes through
 * `openWithOs`: `cmd.exe /c start "" "<path>"` is silently useless because Node
 * escapes the quotes to `\"` and cmd.exe does not treat `\"` as a quote. The
 * full measured table (and why `explorer.exe` was rejected too - it fails on
 * `a,b.txt`) is in `openExternal.ts`.
 *
 * So local files go to the OS opener with the PLAIN path - the form that
 * measurably works. The plumbing lives in `openExternal.ts` so `node --test` can
 * pin the command shape without a vscode import.
 */
async function openOutputFile(target: vscode.Uri): Promise<void> {
  if (await openWithOs(target.fsPath)) return;
  // Fallback for a platform whose opener is missing (bare Linux container):
  // openExternal usually fails the same way there, but it costs nothing to ask.
  try {
    if (await vscode.env.openExternal(target)) return;
  } catch {
    // fall through to reveal
  }
  await vscode.commands.executeCommand('revealFileInOS', target);
  void vscode.window.showWarningMessage(
    `Markdown Live: 无法调用系统默认程序打开 ${target.fsPath}，已在文件管理器中定位。\n` +
      '如果装了 Word / WPS，请在系统设置里把 .docx 关联给它。'
  );
}

/**
 * Tell the user the file exists and where it went.
 *
 * Called AFTER the dialog has already been closed: this awaits a notification
 * with buttons, so anything that waits on it must not be the thing holding a
 * modal open. A silent success is indistinguishable from a silent failure, so
 * every path still ends here.
 */
async function announce(outcome: ExportOutcome): Promise<void> {
  const { output, lines, problems } = outcome;
  const location = output.fsPath;

  if (problems.length > 0) {
    const choice = await vscode.window.showWarningMessage(
      `Markdown Live: 已导出到 ${location},但有 ${problems.length} 项需要确认。`,
      '查看明细',
      '打开文件',
      '显示位置'
    );
    if (choice === '查看明细') {
      const doc = await vscode.workspace.openTextDocument({
        content: `# DOCX 导出待确认项\n\n输出:${location}\n\n${problems.map(item => `- ${item}`).join('\n')}\n`,
        language: 'markdown',
      });
      await vscode.window.showTextDocument(doc);
    }
    if (choice === '打开文件') await openOutputFile(output);
    if (choice === '显示位置') await vscode.commands.executeCommand('revealFileInOS', output);
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `Markdown Live: 已导出 → ${location}${lines.length ? `\n${lines.join(' · ')}` : ''}`,
    '打开文件',
    '显示位置',
    '复制路径'
  );
  if (choice === '打开文件') await openOutputFile(output);
  if (choice === '显示位置') await vscode.commands.executeCommand('revealFileInOS', output);
  if (choice === '复制路径') {
    await vscode.env.clipboard.writeText(location);
    void vscode.window.showInformationMessage('已复制输出路径。');
  }
}

/**
 * What a finished run produced. `announce` is deliberately NOT part of it: the
 * dialog must close as soon as the file exists, and a notification with buttons
 * only resolves when the user clicks one. Awaiting it inside the run kept the
 * dialog frozen on "正在导出…" after the document was already written - the
 * "导出确认后没反应，是不是卡了" complaint.
 */
interface ExportOutcome {
  ok: boolean;
  /** 文件是否真的落盘了（中止/失败时可能没有）。 */
  produced: boolean;
  output: vscode.Uri;
  report?: ExportReport;
  lines: string[];
  problems: string[];
  /** 给对话框就地显示的一行错因。 */
  failure?: string;
  cancelled?: boolean;
}

/**
 * Choices the user makes per export. Everything else (`mdLive.docx.*` settings)
 * is a default that the dialog shows and lets them override in place.
 */
export interface ExportChoices {
  template: TemplateInfo | null;
  numbering: NumberingMode;
  output: vscode.Uri;
}

/** What the webview dialog needs to draw itself. The host stays authoritative. */
export function buildDialogState(
  document: vscode.TextDocument,
  settings: DocxSettings,
  last: Remembered | null,
  revision = 0
): ExportDialogState {
  const libraries = readTemplateLibraries(settings);
  const templates = libraries.merged.map(template => ({
    key: templateKey(template),
    name: template.name,
    scope: template.scope,
    hasFurniture: template.hasFurniture,
    furniture: furnitureTags(template),
    profilePath: template.profilePath,
  }));
  // 上次的模板没了就空着。按字母序抓第一个 = 静默换一套样式，
  // 比“不使用模板”更难发现；要换由用户自己选。
  //
  // `templateName` 这个记忆字段是历史形状（写的是裸名字）。旧值在合并清单里
  // 唯一匹配时照常沿用；匹配不到（模板删了）就回到「不使用模板」。
  const remembered = last?.templateName ?? settings.defaultTemplate ?? null;
  const rememberedKey = remembered
    ? templates.find(t => t.name === remembered || t.key === remembered)?.key ?? null
    : null;
  return {
    fileName: path.basename(document.uri.fsPath),
    outputPath: defaultOutputPath(document.uri.fsPath),
    templates,
    lastTemplate: rememberedKey,
    numbering: last?.numbering ?? (settings.numbering === 'off' ? 'off' : 'auto'),
    templateFolder: settings.globalTemplateFolder,
    projectTemplateFolder: settings.projectTemplateFolder,
    shadowedTemplates: libraries.shadowed,
    revision,
  };
}

/** Resolve a `scope:name` key back to the actual template file. */
function resolveTemplateByKey(settings: DocxSettings, key: string | null): TemplateInfo | null {
  if (!key) return null;
  return readTemplates(settings).find(template => templateKey(template) === key) ?? null;
}

/**
 * Resolve whatever the memory holds - a bare name (historical shape, written by
 * `defaultTemplate` and by exports) or a `scope:name` key - to a template.
 */
function resolveRememberedTemplate(settings: DocxSettings, remembered: string | null): TemplateInfo | null {
  if (!remembered) return null;
  return (
    readTemplates(settings).find(
      template => template.name === remembered || templateKey(template) === remembered
    ) ?? null
  );
}

/**
 * 这个模板**应该**带页眉页脚吗？用于区分「注入失败」与「本来就没有」。
 *
 * `.page` sidecar 目录是家具的实际载体（`hasFurniture` 就是在检测它）。没有它
 * 就等于「这份模板没有家具」，导出后 `pageFurniture: null` 是正确结果。
 */
function templateHasFurniture(template: TemplateInfo | null): boolean {
  return template != null && template.hasFurniture === true;
}

function furnitureTags(template: TemplateInfo): string[] {
  if (!template.hasFurniture) return [];
  // The sidecar is what actually carries the furniture; report it honestly so a
  // "含页眉/页脚/背景" label never promises more than the files support.
  const tags: string[] = [];
  if (template.pageDir && fs.existsSync(template.pageDir)) {
    const entries = fs.readdirSync(template.pageDir);
    if (entries.some(e => /^header\d*\.xml$/i.test(e))) tags.push('页眉');
    if (entries.some(e => /^footer\d*\.xml$/i.test(e))) tags.push('页脚');
    if (entries.some(e => /\.xml$/i.test(e)) && entries.some(e => /background|watermark/i.test(e))) tags.push('背景');
  }
  return tags.length > 0 ? tags : ['版式档案'];
}

export function registerDocxCommands(
  context: vscode.ExtensionContext,
  flush: (uri: vscode.Uri) => Promise<void>,
  channel: ExportDialogChannel
): void {
  const remembered = (): Remembered | null => context.globalState.get<Remembered | null>(REMEMBER_KEY, null);
  const remember = (value: Remembered): void => {
    void context.globalState.update(REMEMBER_KEY, value);
  };

  /**
   * The pipeline, with no UI in it. Every entry point (the dialog, "re-export")
   * funnels through here so the failure messages stay identical.
   *
   * `report(label)` feeds the dialog's stage line; `onStart` hands it the kill
   * switch. Neither is required - the standalone command passes nothing.
   */
  async function performExport(
    document: vscode.TextDocument,
    settings: DocxSettings,
    scriptsDir: string,
    choices: ExportChoices,
    report?: (label: string) => void,
    onStart?: (kill: () => void) => void
  ): Promise<ExportOutcome> {
    const { template, numbering, output } = choices;
    const outcome = (over: Partial<ExportOutcome>): ExportOutcome => ({
      ok: false,
      produced: false,
      output,
      lines: [],
      problems: [],
      ...over,
    });

    report?.('保存文档');
    try {
      await flushAndSave(document, flush);
    } catch (error) {
      const message = `导出前保存失败 — ${error instanceof Error ? error.message : String(error)}`;
      void vscode.window.showErrorMessage(`Markdown Live: ${message}`);
      return outcome({ failure: message });
    }

    const numbered = applyNumbering(document.getText(), numbering);
    let exportSource = document.uri.fsPath;
    let scratch: string | null = null;
    if (numbered.changed) {
      report?.('生成编号副本');
      scratch = numberedScratchPath(document.uri.fsPath);
      try {
        await fs.promises.writeFile(scratch, numbered.markdown, 'utf8');
        exportSource = scratch;
      } catch (error) {
        const message = `无法写入编号副本 — ${error instanceof Error ? error.message : String(error)}`;
        void vscode.window.showErrorMessage(`Markdown Live: ${message}`);
        return outcome({ failure: message });
      }
    }

    const args = buildMd2DocxArgs({
      scriptsDir,
      markdownPath: exportSource,
      outputDocx: output.fsPath,
      profilePath: template?.profilePath ?? null,
      toc: settings.toc,
      tocDepth: settings.tocDepth,
      page: settings.page,
      margins: settings.margins || undefined,
      bodyFontEastAsia: settings.bodyFontEastAsia,
      bodyFontLatin: settings.bodyFontLatin,
      headingFontEastAsia: settings.headingFontEastAsia,
      bodySizeHalfPt: settings.bodySizeHalfPt,
    });

    report?.('调用导出脚本（pandoc + 图片）');
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `正在导出 DOCX → ${path.basename(output.fsPath)}${template ? `(模板:${template.name})` : '(默认模板)'}…`,
        cancellable: false,
      },
      async () => {
        try {
          return await runScript(args, path.dirname(document.uri.fsPath), kill => {
            onStart?.(kill);
            // md2docx echoes the pandoc command line before it runs it; that is
            // the long part, so say so instead of leaving a static label.
            report?.(template ? 'pandoc 生成 Word + 注入页眉页脚' : 'pandoc 生成 Word');
          });
        } finally {
          if (scratch) await fs.promises.rm(scratch, { force: true });
        }
      }
    );

    if (result.killed) {
      return outcome({
        cancelled: true,
        produced: fs.existsSync(output.fsPath),
        failure: '导出已中止。',
      });
    }

    const parsed = parseExportReport(result.stdout, result.stderr, result.exitCode, output.fsPath);
    if (!fs.existsSync(output.fsPath)) {
      const detail = (parsed.stderr || result.stderr || result.stdout).slice(0, 600);
      return outcome({
        failure: `导出失败，没有生成文件。${detail ? `\n${detail}` : ''}`,
      });
    }

    const furniture = parsed.furniture;
    // 「该有家具吗」由模板自己答：有 .page sidecar（或家用提示里标了页眉/页脚/背景）
    // 才期待注入。从一份干净 docx 建的模板没有 sidecar，报告里 pageFurniture 是 null，
    // 以前会被判成「页眉页脚没有正确注入」——一个合法模板被当成坏成品。
    const furnitureProblems = checkFurniture(parsed, template !== null, templateHasFurniture(template));
    const lines = [
      template ? `模板「${template.name}」` : '默认模板',
      numbered.changed ? `编号 ${numbered.numbered} 个标题` : '未加编号',
      numbered.alreadyNumbered > 0 ? `跳过已编号 ${numbered.alreadyNumbered} 个` : '',
      furniture?.applied
        ? `页眉 ${furniture.headers?.length ?? 0} · 页脚 ${furniture.footers?.length ?? 0} · 背景${furniture.background ? '已应用' : '无'}`
        : '',
      parsed.pageBreaks ? `分页符 ${parsed.pageBreaks} 处` : '',
    ].filter(Boolean);

    if (furnitureProblems.length > 0) {
      // 选了模板却没注入家具 = 成品是错的，不是提示。
      return outcome({
        produced: true,
        report: parsed,
        lines,
        failure: `已导出到 ${output.fsPath}，但模板的页眉页脚没有正确注入：${furnitureProblems.join(';')}`,
      });
    }

    return outcome({
      ok: true,
      produced: true,
      report: parsed,
      lines,
      problems: [...(parsed.warnings ?? []), ...compareCounts(parsed)],
    });
  }

  /** Guard shared by every entry point: the docx pipeline scripts and pandoc must exist. */
  function scriptsDirFor(settings: DocxSettings): string | null {
    return findSkillScripts(settings.skillPath, os.homedir(), { existsSync: p => fs.existsSync(p) }, settings.extensionUriFsPath)?.scriptsDir ?? null;
  }

  /**
   * Why export cannot run, or null. Silent (no modal): the dialog replaces its
   * whole form with this, because a selectable form whose submit button lies is
   * worse than an install prompt.
   */
  function blocker(settings: DocxSettings): ExportBlocker | null {
    if (!scriptsDirFor(settings)) {
      return {
        kind: 'skill',
        title: '内置 docx 管线缺失',
        detail:
          '导出脚本应该随扩展自带（resources/docx-pipeline）。找不到说明安装损坏，请重装扩展，或用下方设置指到自定义的脚本目录。',
        setting: 'mdLive.docx.skillPath',
      };
    }
    if (!pandocAvailable()) {
      return {
        kind: 'pandoc',
        title: '未安装 pandoc 3.x',
        detail: 'pandoc 是生成 Word 的唯一可靠通道，PATH 里找不到它就无法导出。',
        command: 'winget install --id JohnMacFarlane.Pandoc',
        url: 'https://pandoc.org/installing.html',
      };
    }
    return null;
  }

  /* ------------------------------------------------------- webview dialog */

  async function openDialog(document: vscode.TextDocument): Promise<void> {
    const settings = readSettings(document.uri, context.extensionUri, context.globalStorageUri);
    const blocked = blocker(settings) ?? undefined;
    const state: ExportDialogState = {
      ...buildDialogState(document, settings, remembered(), bumpRevision(document.uri.toString())),
      blocked,
    };
    // 导出只有一套 UI。没有就绪富文本视图（在资源管理器右键一个没打开的文件、
    // 或视图还在初始化）就先把文件开到富文本里，而不是退回另一套向导。
    if (!channel.postToLiveView(document.uri, { type: 'export.dialog.open', state })) {
      const opened = await channel.ensureLiveView(document.uri);
      if (!opened || !channel.postToLiveView(document.uri, { type: 'export.dialog.open', state })) {
        void vscode.window.showErrorMessage(
          blocked
            ? `Markdown Live: 无法导出 Word — ${blocked.title}。${blocked.detail}`
            : 'Markdown Live: 无法在这个文件上打开富文本编辑器，因此弹不出导出对话框。请确认它已被 Markdown Live 编辑器打开。'
        );
        return;
      }
    }
    liveExports.set(document.uri.toString(), { document, settings });
  }

  /** Per-document context the dialog needs between its own messages. */
  const liveExports = new Map<
    string,
    {
      document: vscode.TextDocument;
      settings: DocxSettings;
      /** 新建模板步骤：选了哪个源文件、建议叫什么。 */
      draft?: ExportNewTemplateDraft;
      /** 正在跑的导出子进程的开关，由 abort 按。 */
      kill?: () => void;
    }
  >();
  /** Lets the dialog tell a deliberate host re-selection from a plain refresh. */
  const revisions = new Map<string, number>();
  const bumpRevision = (key: string): number => {
    const next = (revisions.get(key) ?? 0) + 1;
    revisions.set(key, next);
    return next;
  };

  async function handleDialog(
    document: vscode.TextDocument,
    post: (message: HostToWebview) => void,
    message: ExportDialogMessage
  ): Promise<void> {
    const key = document.uri.toString();
    const live = liveExports.get(key);
    if (message.action === 'cancel') {
      liveExports.delete(key);
      return;
    }
    if (!live) {
      void vscode.window.showWarningMessage('Markdown Live: 导出对话框已失效，请重新右键导出。');
      return;
    }
    const { settings } = live;

    if (message.action === 'browse') {
      const output = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultOutputPath(document.uri.fsPath)),
        filters: { 'Word 文档': ['docx'] },
        saveLabel: '导出为 DOCX',
      });
      // Cancel must leave the dialog open with whatever it already had.
      if (output) post({ type: 'export.dialog.path', outputPath: output.fsPath });
      return;
    }

    if (message.action === 'openSettings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'mdLive.docx');
      return;
    }

    if (message.action === 'newTemplate' || message.action === 'newTemplatePick') {
      // 第一步：选源文件（系统级对话框，居中）。名字不在这里问——
      // showInputBox 出现在窗口最上面，跟对话框隔着一整个编辑器，用户找不到。
      const sourcePath = await pickTemplateSource();
      const state = buildDialogState(document, settings, remembered(), key === '' ? 0 : revisions.get(key) ?? 0);
      if (!sourcePath) {
        // 没选文件：留在原步骤，不拿新 state 盖掉用户已经填的东西。
        if (message.action === 'newTemplatePick' && live.draft) {
          post({ type: 'export.dialog.state', state: { ...state, newTemplate: live.draft } });
        }
        return;
      }
      live.draft = {
        sourcePath,
        suggestedName: suggestedTemplateName(sourcePath),
        scope: 'global',
      };
      post({ type: 'export.dialog.state', state: { ...state, newTemplate: live.draft } });
      return;
    }

    if (message.action === 'newTemplateBack') {
      live.draft = undefined;
      post({ type: 'export.dialog.state', state: buildDialogState(document, settings, remembered(), revisions.get(key) ?? 0) });
      return;
    }

    if (message.action === 'newTemplateCreate') {
      const made = await createTemplateFromSource(
        settings,
        message.sourcePath,
        message.name,
        message.scope
      );
      const state = buildDialogState(document, settings, remembered(), bumpRevision(key));
      if (!made.template) {
        // 留在新建步骤里报错，名字保留用户输的，不要逐回表单让人从头来过。
        live.draft = {
          sourcePath: message.sourcePath,
          suggestedName: message.name,
          scope: message.scope,
          error: made.error,
        };
        post({ type: 'export.dialog.state', state: { ...state, newTemplate: live.draft } });
        return;
      }
      live.draft = undefined;
      // 用户刚亲手建的模板，不选上就等于“点了没反应”。这不是静默替换。
      state.lastTemplate = templateKey(made.template);
      const tags = furnitureTags(made.template);
      const where = made.template.scope === 'global' ? '全局模板库' : '项目模板库';
      state.notice = `模板「${made.template.name}」已创建到${where}并选中${tags.length ? `（含${tags.join(' / ')}）` : '（未检出页眉页脚）'}。`;
      post({ type: 'export.dialog.state', state });
      return;
    }

    if (message.action === 'deleteTemplate') {
      const gone = message.key;
      const parsed = parseTemplateKey(gone);
      await removeTemplate(settings, gone);
      const state = buildDialogState(document, settings, remembered(), bumpRevision(key));
      if (parsed && !state.templates.some(t => t.key === gone)) {
        // 删了就不替他选。告知原因，由用户自己改。
        state.notice = `模板「${parsed.name}」已删除，已改回「不使用模板」；需要的话请手动选一个。`;
      }
      post({ type: 'export.dialog.state', state });
      return;
    }

    if (message.action === 'abort') {
      // 真正杀掉子进程。只把对话框关掉而后台继续跑，用户看到的还是“卡住”。
      live.kill?.();
      post({ type: 'export.dialog.progress', label: '已请求中止' });
      return;
    }

    // action === 'submit'
    const values = message.values;
    // Blocked is re-checked here: the environment can change while the dialog is
    // open, and the form should not even have been shown then.
    const blockedNow = blocker(settings);
    if (blockedNow) {
      post({ type: 'export.dialog.result', ok: false, message: `${blockedNow.title}，无法导出。` });
      return;
    }
    if (!values.outputPath) {
      post({ type: 'export.dialog.result', ok: false, message: '请填写输出文件路径。' });
      return;
    }
    // Re-checked here: the environment can change between opening the dialog and
    // pressing 导出, and the dialog must not pretend a run happened.
    const scriptsDir = scriptsDirFor(settings);
    if (!scriptsDir) {
      post({ type: 'export.dialog.result', ok: false, message: 'docx 管线脚本仍找不到，无法导出。' });
      return;
    }
    if (!pandocAvailable()) {
      post({ type: 'export.dialog.result', ok: false, message: 'pandoc 仍未安装，无法生成 Word。' });
      return;
    }
    const output = vscode.Uri.file(values.outputPath);
    const kill = new Set<() => void>();
    live.kill = () => {
      for (const stop of kill) stop();
    };
    post({ type: 'export.dialog.busy', busy: true, label: '正在导出…' });
    let outcome: ExportOutcome;
    try {
      outcome = await performExport(
        document,
        settings,
        scriptsDir,
        {
          template: resolveTemplateByKey(settings, values.templateKey),
          numbering: values.numbering,
          output,
        },
        label => post({ type: 'export.dialog.progress', label }),
        stop => kill.add(stop)
      );
    } catch (error) {
      outcome = {
        ok: false,
        produced: false,
        output,
        lines: [],
        problems: [],
        failure: error instanceof Error ? error.message : String(error),
      };
    }
    live.kill = undefined;
    liveExports.delete(key);
    if (outcome.ok) {
      // 记裸名字：清单里名字是唯一的（项目库优先），而裸名字在换工作区后也仍然
      // 能匹配上全局库里的同一个模板；`scope:name` 会跟着项目库一起失效。
      const used = resolveTemplateByKey(settings, values.templateKey);
      remember({ templateName: used?.name ?? null, numbering: values.numbering });
    }
    // 先收对话框，再弹通知。通知要等用户点一下才 resolve，把它放在
    // 对话框关闭之前，就是“导出后没反应”的真相。
    post({ type: 'export.dialog.busy', busy: false });
    post({ type: 'export.dialog.result', ok: outcome.ok, message: outcome.failure });
    if (outcome.ok) {
      await announce(outcome);
    } else if (!outcome.cancelled) {
      // 失败只写进对话框状态行，而对话框生活在可能被销毁的 webview 里
      // （retainContextWhenHidden:false）——导出中切走标签、或顺手关掉
      // 对话框，原因就再没人看到。失败必须像成功一样走通知，否则就是
      // “导出失败且看不到问题所在”。
      void vscode.window.showErrorMessage(`Markdown Live: 导出失败 — ${outcome.failure ?? '未知原因'}`);
    } else {
      void vscode.window.showInformationMessage('Markdown Live: 导出已中止。');
    }
  }

  channel.setExportDialogHandler(handleDialog);

  /**
   * "再导出"：沿用上次模板与章节号，只问一句写到哪。
   * 写位置不能省——静默覆盖一个已存在的 Word 比多弹一次保存框危验得多。
   */
  async function runAgain(document: vscode.TextDocument): Promise<void> {
    const settings = readSettings(document.uri, context.extensionUri, context.globalStorageUri);
    const scriptsDir = scriptsDirFor(settings);
    if (!scriptsDir) {
      const blocked = blocker(settings);
      void vscode.window.showErrorMessage(`Markdown Live: 无法导出 Word — ${blocked?.title ?? '依赖缺失'}`);
      return;
    }
    const last = remembered();
    if (!last) {
      void vscode.window.showInformationMessage('还没有可复用的设置，先走一次完整导出。');
      await openDialog(document);
      return;
    }
    const output = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultOutputPath(document.uri.fsPath)),
      filters: { 'Word 文档': ['docx'] },
      saveLabel: '导出为 DOCX',
    });
    if (!output) return;

    const outcome = await performExport(document, settings, scriptsDir, {
      template: resolveRememberedTemplate(settings, last.templateName),
      numbering: last.numbering,
      output,
    });
    // 没有对话框要收，这里可以直接等通知。
    if (outcome.failure) void vscode.window.showErrorMessage(`Markdown Live: ${outcome.failure}`);
    else if (outcome.ok) await announce(outcome);
  }

  async function runExport(explicit?: vscode.Uri | vscode.TextDocument, reuseLast = false): Promise<void> {
    const document = resolveDocument(explicit);
    if (!document) {
      // 这条提示必须说清为什么找不到 —— 之前只说"请先打开文档",而用户明明开着。
      void vscode.window.showWarningMessage(
        'Markdown Live: 当前活动标签不是一个已打开的文档,无法确定要导出哪一个。请在某个 Markdown 文件里再执行。'
      );
      return;
    }

    // "再导出" 不弹对话框：它的存在意义就是少问问题。
    if (reuseLast) {
      await runAgain(document);
      return;
    }

    await openDialog(document);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('mdLive.docx.export', (target?: vscode.Uri | vscode.TextDocument) =>
      runExport(target, false)
    ),
    // 没有可复用设置的情况由 runAgain 自己处理，不在这里重复一遍判断。
    vscode.commands.registerCommand('mdLive.docx.exportAgain', (target?: vscode.Uri | vscode.TextDocument) =>
      runExport(target, true)
    ),
    vscode.commands.registerCommand('mdLive.docx.createTemplate', () => createTemplate(readSettings(undefined, context.extensionUri, context.globalStorageUri))),
    vscode.commands.registerCommand('mdLive.docx.manageTemplates', async () => {
      const settings = readSettings(undefined, context.extensionUri, context.globalStorageUri);
      const libraries = readTemplateLibraries(settings);
      type Managed = vscode.QuickPickItem & { action: 'inspect' | 'create' | 'delete' | 'default'; key?: string };
      const managedItems: Managed[] = [
        ...libraries.merged.map((template): Managed => ({
          label: `$(file-zip) ${template.name}`,
          description: `${template.scope === 'global' ? '全局' : '项目'} · ${template.hasFurniture ? '含页眉 / 页脚 / 背景' : '无页眉页脚'}`,
          detail: template.profilePath,
          action: 'inspect',
          key: templateKey(template),
        })),
        ...(libraries.shadowed.length > 0
          ? [
              {
                label: `$(warning) 全局库里有同名模板被项目库遮住：${libraries.shadowed.join('、')}`,
                action: 'inspect' as const,
              },
            ]
          : []),
        { label: '', kind: vscode.QuickPickItemKind.Separator, action: 'inspect' },
        { label: '$(plus) 从 DOCX 建立模板…', action: 'create' },
        { label: '$(trash) 删除模板…', action: 'delete' },
        { label: '$(gear) 设置为默认模板…', action: 'default' },
      ];
      const picked = await vscode.window.showQuickPick(managedItems, {
        placeHolder: `全局库：${settings.globalTemplateFolder}`,
        ignoreFocusOut: true,
      });
      if (!picked) return;
      if (picked.action === 'create') {
        await createTemplate(settings);
        return;
      }
      if (picked.action === 'delete') {
        await deleteTemplate(settings);
        return;
      }
      if (picked.action === 'default') {
        const target = await vscode.window.showQuickPick(
          readTemplates(settings).map(template => ({
            label: template.name,
            description: template.scope === 'global' ? '全局' : '项目',
          })),
          { placeHolder: '选择默认模板', ignoreFocusOut: true }
        );
        if (!target) return;
        // 写裸名字：与 `Remembered.templateName` 及对话框的记忆兼容。
        await vscode.workspace
          .getConfiguration('mdLive.docx')
          .update('defaultTemplate', target.label, vscode.ConfigurationTarget.Workspace);
        void vscode.window.showInformationMessage(`「${target.label}」已设为默认模板。`);
        return;
      }
      if (typeof picked.detail === 'string') {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(picked.detail));
      }
    })
  );
}

/**
 * Delete one template, addressed by its `scope:name` key.
 *
 * The key is what makes 删除 hit the file the user was looking at: the merged
 * listing drops a GLOBAL template shadowed by a project one, so a name-only
 * lookup could resolve to a file that is not even in the list.
 */
async function removeTemplate(settings: DocxSettings, key: string): Promise<void> {
  const target = readTemplates(settings).find(template => templateKey(template) === key);
  if (!target) {
    const parsed = parseTemplateKey(key);
    void vscode.window.showInformationMessage(`模板「${parsed?.name ?? key}」已经不在了。`);
    return;
  }
  const where = target.scope === 'global' ? '全局' : '项目';
  const confirm = await vscode.window.showWarningMessage(
    `删除${where}模板「${target.name}」?它的 .style.json 与 .page 目录都会移除。`,
    { modal: true },
    '删除'
  );
  if (confirm !== '删除') return;
  await fs.promises.rm(target.profilePath, { force: true });
  if (target.pageDir) await fs.promises.rm(target.pageDir, { recursive: true, force: true });
  void vscode.window.showInformationMessage(`模板「${target.name}」已删除。`);
}
