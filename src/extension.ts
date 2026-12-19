import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { LeetCodeClient, SearchItem } from './api';
import { AuthManager } from './auth';
import { generate, Lang, LANG_EXT, LANG_LABEL, parseLcHeader } from './codegen';
import { PreviewPanel } from './preview';
import { ProblemStore, STUDY_PLANS } from './problemStore';
import { computeCategoryStats, getRecommendConfig, RecommendConfig, smartRecommend } from './recommender';
import { runLocal, submit, testRemote } from './runner';
import { AccountProvider, ProblemRef, ProblemsetProvider, refOf, refOfStudyPlan } from './views';

let ctx: vscode.ExtensionContext;
const client = new LeetCodeClient();
let auth: AuthManager;
let store: ProblemStore;
let preview: PreviewPanel;
let problemsetView: ProblemsetProvider;

export async function activate(context: vscode.ExtensionContext) {
  ctx = context;
  fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });
  auth = new AuthManager(context, client);
  store = new ProblemStore(context);
  preview = new PreviewPanel(client, store);
  problemsetView = new ProblemsetProvider(store);
  const accountView = new AccountProvider(auth, store);

  const reg = (id: string, fn: (...args: any[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('lcHelper.problemset', problemsetView),
    vscode.window.registerTreeDataProvider('lcHelper.account', accountView),
  );

  // ---------------- 状态栏
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  const renderStatus = () => {
    const u = auth.user;
    if (u?.isSignedIn) {
      const slug = u.userSlug || u.username;
      status.text = `$(account) 力扣: ${u.realName || slug}`;
      status.tooltip = `@${slug}（点击搜索题目）`;
      status.command = 'lcHelper.search';
    } else {
      status.text = '$(sign-in) 力扣: 未登录';
      status.tooltip = '点击使用系统默认浏览器登录 leetcode.cn';
      status.command = 'lcHelper.login';
    }
    status.show();
  };
  auth.onDidChange(renderStatus);
  context.subscriptions.push(status);

  // ---------------- 编辑器上下文
  const updateEditorContext = () => {
    const doc = vscode.window.activeTextEditor?.document;
    const isLc = !!doc && !!parseLcHeader(doc.getText(new vscode.Range(0, 0, 5, 0)));
    vscode.commands.executeCommand('setContext', 'lcHelper.isLcFile', isLc);
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updateEditorContext));
  updateEditorContext();

  // ---------------- 命令
  reg('lcHelper.login', async () => {
    if (await auth.openLoginPanel(false)) {
      await syncStatus(false);
    }
  });
  reg('lcHelper.loginWithCookie', async () => {
    if (await auth.loginWithCookie()) {
      await syncStatus(false);
    }
  });
  reg('lcHelper.logout', async () => {
    const ok = await vscode.window.showWarningMessage('确定退出 leetcode.cn 登录？', { modal: true }, '退出');
    if (ok) {
      await auth.clear();
      await store.clearStatus();
    }
  });
  reg('lcHelper.search', searchProblems);
  reg('lcHelper.openProblem', openProblemByInput);
  reg('lcHelper.preview', (arg?: unknown) => {
    const ref = toRef(arg);
    if (ref) {
      preview.show(ref);
    }
  });
  reg('lcHelper.generateCode', (arg?: unknown, lang?: Lang) => generateCode(toRef(arg), lang));
  reg('lcHelper.openInBrowser', (arg?: unknown) => {
    const ref = toRef(arg);
    if (ref) {
      vscode.env.openExternal(vscode.Uri.parse(`https://leetcode.cn/problems/${ref.slug}/`));
    }
  });
  reg('lcHelper.runLocal', runLocal);
  reg('lcHelper.testRemote', () => testRemote(client));
  reg('lcHelper.submit', () => submit(client, store));
  reg('lcHelper.refreshProblemset', () => loadProblemset(true));
  reg('lcHelper.syncStatus', () => syncStatus(false));
  reg('lcHelper.setRatingFilter', setRatingFilter);
  reg('lcHelper.setStudyPlanFilter', setStudyPlanFilter);
  reg('lcHelper.clearStudyPlanFilter', () => store.updateFilter({ studyPlanKey: '' }));
  reg('lcHelper.setTagFilter', setTagFilter);
  reg('lcHelper.clearTagFilter', () => store.updateFilter({ tagIds: [] }));
  reg('lcHelper.toggleGroupMode', () => {
    if (store.filter.studyPlanKey) {
      return store.updateFilter({
        studyPlanGroupMode: store.filter.studyPlanGroupMode === 'section' ? 'rating' : 'section',
      });
    }
    return store.updateFilter({ groupMode: store.filter.groupMode === 'rating' ? 'contest' : 'rating' });
  });
  reg('lcHelper.toggleHideSolved', () => store.updateFilter({ hideSolved: !store.filter.hideSolved }));
  reg('lcHelper.randomProblem', randomProblem);
  reg('lcHelper.smartRecommend', (planKey?: string) => smartRecommendCommand(typeof planKey === 'string' ? planKey : undefined));
  reg('lcHelper.showCategoryStats', showCategoryStatsCommand);
  reg('lcHelper.addFavorite', (arg?: unknown) => addFavorite(toRef(arg)));
  reg('lcHelper.removeFavorite', (arg?: unknown) => removeFavorite(toRef(arg)));
  reg('lcHelper.toggleFavorite', (arg?: unknown) => toggleFavorite(toRef(arg)));
  reg('lcHelper.clearFavorites', clearFavorites);
  reg('lcHelper.randomFavorite', randomFavorite);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('lcHelper.ratingBucketSize')) {
        problemsetView.refresh();
      }
    }),
  );

  await auth.init();
  renderStatus();
  loadProblemset(false).then(() => {
    // 后台静默预热本地题单缓存（缺失或超过 7 天过期时静默拉取，不阻塞界面）
    void store.prefetchAllStudyPlansInBackground(false);
  });
  if (client.signedIn && store.solvedCount === 0) {
    syncStatus(true);
  }
}

export function deactivate() {}

// ======================================================================

function toRef(arg: unknown): ProblemRef | undefined {
  if (!arg || typeof arg !== 'object') {
    return undefined;
  }
  const a = arg as Record<string, any>;
  if (a.slug && a.id) {
    return a as ProblemRef;
  }
  if (a.kind === 'problem' && a.problem) {
    return refOf(a.problem);
  }
  if (a.kind === 'spProblem' && a.entry?.problem) {
    return refOfStudyPlan(a.entry.problem, a.entry.rating);
  }
  if (a.kind === 'favorite' && a.fav) {
    const f = a.fav;
    return { id: f.id, slug: f.slug, title: f.title, rating: f.rating };
  }
  return undefined;
}

async function loadProblemset(force: boolean) {
  problemsetView.error = undefined;
  try {
    await vscode.window.withProgress(
      { location: { viewId: 'lcHelper.problemset' }, title: '加载题单' },
      () => store.load(force),
    );
    if (force) {
      vscode.window.showInformationMessage(`lc-rating 题单已刷新，共 ${store.problems.length} 题。`);
    }
  } catch (e) {
    problemsetView.error = (e as Error).message;
    problemsetView.refresh();
  }
}

async function syncStatus(silent: boolean) {
  if (!client.signedIn) {
    if (!silent) {
      const a = await vscode.window.showWarningMessage('同步 AC 状态需要先登录 leetcode.cn。', '默认浏览器登录');
      if (a) {
        vscode.commands.executeCommand('lcHelper.login');
      }
    }
    return;
  }
  try {
    const n = await vscode.window.withProgress(
      { location: silent ? { viewId: 'lcHelper.problemset' } : vscode.ProgressLocation.Notification, title: '同步 AC 状态…' },
      (p) => store.syncStatus(client, (msg) => p.report({ message: msg })),
    );
    // 同步刷新一次用户信息（含简单/中等/困难统计）
    client
      .userStatus()
      .then((u) => {
        if (u.isSignedIn && auth.user) {
          auth.user.acStats = u.acStats;
        }
      })
      .catch(() => undefined);
    if (!silent) {
      const ratedSolved = store.problems.filter((p) => store.isSolved(p.id, p.titleSlug)).length;
      vscode.window.showInformationMessage(
        `同步完成：全站已通过 ${n} 题${store.problems.length ? `（lc-rating 题单内 ${ratedSolved} 题）` : ''}。`,
      );
    }
  } catch (e) {
    vscode.window.showErrorMessage(`同步失败：${(e as Error).message}`);
  }
}

// ---------------- 搜索

interface SearchPick extends vscode.QuickPickItem {
  ref?: ProblemRef;
}

const genButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('file-code'), tooltip: '直接生成代码' };
const favAddButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('star-empty'), tooltip: '收藏题目' };
const favRemoveButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('star-full'), tooltip: '取消收藏' };
const browserButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('link-external'), tooltip: '在浏览器打开' };

function diffLabel(d: string): string {
  const m: Record<string, string> = { EASY: '简单', MEDIUM: '中等', HARD: '困难', Easy: '简单', Medium: '中等', Hard: '困难' };
  return m[d] ?? d;
}

function toPick(item: SearchItem): SearchPick {
  const rated = store.byId(item.frontendQuestionId) ?? store.bySlug(item.titleSlug);
  const solved = item.status === 'AC' || store.isSolved(item.frontendQuestionId, item.titleSlug);
  const fav = store.isFavorite(item.frontendQuestionId, item.titleSlug);
  const title = item.titleCn || item.title;
  return {
    label: `${solved ? '$(pass-filled) ' : ''}${fav ? '$(star-full) ' : ''}${item.frontendQuestionId}. ${title}`,
    description: [diffLabel(item.difficulty), rated ? `难度分 ${Math.round(rated.rating)}` : '', item.paidOnly ? '🔒' : '']
      .filter(Boolean)
      .join(' · '),
    detail: item.titleCn && item.title !== item.titleCn ? item.title : undefined,
    buttons: [fav ? favRemoveButton : favAddButton, genButton, browserButton],
    alwaysShow: true,
    ref: { id: item.frontendQuestionId, slug: item.titleSlug, title, rating: rated?.rating },
  };
}

async function searchProblems() {
  const qp = vscode.window.createQuickPick<SearchPick>();
  qp.title = '搜索 leetcode.cn 全站题目（题号 / 中英文标题 / slug / 链接）';
  qp.placeholder = '例如：1、862、LCR 001、子数组、two-sum 或直接粘贴题目链接';
  qp.matchOnDescription = false;
  qp.matchOnDetail = false;
  let timer: NodeJS.Timeout | undefined;
  let seq = 0;
  const run = async (raw: string) => {
    const my = ++seq;
    const kw = raw.trim();
    if (!kw) {
      qp.items = [];
      qp.busy = false;
      return;
    }
    qp.busy = true;
    try {
      const isUrl = /leetcode\.(?:cn|com)\/problems\//i.test(kw);
      const [exact, list] = await Promise.all([
        client.findExact(kw).catch(() => undefined),
        isUrl ? Promise.resolve([] as SearchItem[]) : client.search(kw, 40),
      ]);
      if (my !== seq) {
        return;
      }
      const merged: SearchItem[] = [];
      const seen = new Set<string>();
      if (exact) {
        merged.push(exact);
        seen.add(exact.titleSlug);
      }
      const lower = kw.toLowerCase();
      list.sort(
        (a, b) =>
          Number(b.frontendQuestionId.toLowerCase() === lower || b.titleSlug.toLowerCase() === lower) -
          Number(a.frontendQuestionId.toLowerCase() === lower || a.titleSlug.toLowerCase() === lower),
      );
      for (const item of list) {
        if (!seen.has(item.titleSlug)) {
          seen.add(item.titleSlug);
          merged.push(item);
        }
      }
      qp.items = merged.length
        ? merged.map(toPick)
        : [{ label: `$(info) 未找到匹配「${kw}」的题目`, alwaysShow: true }];
    } catch (e) {
      if (my === seq) {
        qp.items = [{ label: `$(error) 搜索失败：${(e as Error).message}`, alwaysShow: true }];
      }
    } finally {
      if (my === seq) {
        qp.busy = false;
      }
    }
  };
  qp.onDidChangeValue((v) => {
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => run(v), 300);
  });
  qp.onDidTriggerItemButton(async (e) => {
    if (!e.item.ref) {
      return;
    }
    if (e.button === favAddButton || e.button === favRemoveButton) {
      const added = await store.toggleFavorite(e.item.ref);
      vscode.window.setStatusBarMessage(
        added ? `已收藏：${e.item.ref.id}. ${e.item.ref.title}` : `已取消收藏：${e.item.ref.id}. ${e.item.ref.title}`,
        3000,
      );
      // 刷新当前列表中该项的星标按钮
      qp.items = qp.items.map((it) => {
        if (it.ref?.id !== e.item.ref?.id) {
          return it;
        }
        const cleanLabel = it.label.replace('$(star-full) ', '');
        const label = added
          ? cleanLabel.startsWith('$(pass-filled) ')
            ? cleanLabel.replace('$(pass-filled) ', '$(pass-filled) $(star-full) ')
            : `$(star-full) ${cleanLabel}`
          : cleanLabel;
        return { ...it, label, buttons: [added ? favRemoveButton : favAddButton, genButton, browserButton] };
      });
      return;
    }
    qp.hide();
    if (e.button === genButton) {
      generateCode(e.item.ref);
    } else {
      vscode.env.openExternal(vscode.Uri.parse(`https://leetcode.cn/problems/${e.item.ref.slug}/`));
    }
  });
  qp.onDidAccept(() => {
    const it = qp.selectedItems[0];
    if (it?.ref) {
      qp.hide();
      preview.show(it.ref);
    }
  });
  qp.onDidHide(() => qp.dispose());
  qp.show();
}

async function resolveRef(input: string): Promise<ProblemRef | undefined> {
  const s = input.trim();
  const rated = store.byId(s) ?? store.bySlug(s);
  if (rated) {
    return refOf(rated);
  }
  const exact = await client.findExact(s);
  if (exact) {
    return toPick(exact).ref;
  }
  const res = await client.search(s, 10);
  const hit = res.find((r) => r.frontendQuestionId.toLowerCase() === s.toLowerCase()) ?? res[0];
  return hit ? toPick(hit).ref : undefined;
}

async function openProblemByInput() {
  const v = await vscode.window.showInputBox({ title: '打开题目', prompt: '输入题号、slug 或题目链接', placeHolder: '862' });
  if (!v) {
    return;
  }
  try {
    const ref = await resolveRef(v);
    if (!ref) {
      vscode.window.showWarningMessage(`找不到题目：${v}`);
      return;
    }
    preview.show(ref);
  } catch (e) {
    vscode.window.showErrorMessage((e as Error).message);
  }
}

// ---------------- 代码生成

function outputDir(): string | undefined {
  const cfg = vscode.workspace.getConfiguration('lcHelper');
  const custom = cfg.get<string>('outputDir', '').trim();
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (custom && path.isAbsolute(custom)) {
    return custom;
  }
  if (!root) {
    return undefined;
  }
  return custom ? path.join(root, custom) : root;
}

function ensureHelper(dir: string, lang: Lang) {
  const name = lang === 'cpp' ? 'lc_helper.h' : 'lc_helper.py';
  const target = path.join(dir, name);
  const tpl = fs.readFileSync(path.join(ctx.extensionPath, 'templates', name), 'utf8');
  if (fs.existsSync(target)) {
    const cur = fs.readFileSync(target, 'utf8');
    // 只更新由插件生成、且未被用户改动过标记行的文件
    if (cur === tpl || !cur.includes('由 LeetCode CN Helper 插件生成')) {
      return;
    }
  }
  fs.writeFileSync(target, tpl);
}

async function pickLang(lang?: Lang): Promise<Lang | undefined> {
  if (lang) {
    return lang;
  }
  const def = vscode.workspace.getConfiguration('lcHelper').get<string>('defaultLanguage', 'cpp');
  if (def === 'cpp' || def === 'python3') {
    return def;
  }
  const p = await vscode.window.showQuickPick(
    (['cpp', 'python3'] as Lang[]).map((l) => ({ label: LANG_LABEL[l], value: l })),
    { title: '选择语言' },
  );
  return p?.value;
}

async function generateCode(ref: ProblemRef | undefined, langArg?: Lang) {
  if (!ref) {
    const v = await vscode.window.showInputBox({ title: '生成代码', prompt: '输入题号、slug 或题目链接' });
    if (!v) {
      return;
    }
    ref = await resolveRef(v);
    if (!ref) {
      vscode.window.showWarningMessage(`找不到题目：${v}`);
      return;
    }
  }
  const lang = await pickLang(langArg);
  if (!lang) {
    return;
  }
  let dir = outputDir();
  if (!dir) {
    const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: '选择代码保存目录' });
    if (!picked?.length) {
      return;
    }
    dir = picked[0].fsPath;
  }
  try {
    const q = await client.question(ref.slug);
    const rated = store.byId(q.questionFrontendId) ?? store.bySlug(q.titleSlug);
    const pattern = vscode.workspace.getConfiguration('lcHelper').get<string>('fileNamePattern', '${id}');
    const base = pattern
      .replace(/\$\{id\}/g, q.questionFrontendId)
      .replace(/\$\{slug\}/g, q.titleSlug)
      .replace(/\$\{title\}/g, q.translatedTitle || q.title)
      .replace(/[\\/:*?"<>|\s]+/g, '_');
    fs.mkdirSync(dir, { recursive: true });
    ensureHelper(dir, lang);
    const file = path.join(dir, `${base}.${LANG_EXT[lang]}`);
    let exists = fs.existsSync(file);
    if (exists) {
      const a = await vscode.window.showInformationMessage(`${path.basename(file)} 已存在。`, '打开已有文件', '覆盖重新生成');
      if (!a) {
        return;
      }
      if (a === '覆盖重新生成') {
        exists = false;
      }
    }
    if (!exists) {
      const code = generate(q, lang, { rating: rated?.rating, contestTitle: rated ? store.contest(rated.contestId)?.title : undefined });
      fs.writeFileSync(file, code);
    }
    const doc = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
    // 光标定位到第一个函数体
    const text = doc.getText();
    const start = text.indexOf('@lc code=start');
    const re = lang === 'cpp' ? /\)\s*(const\s*)?\{\s*\n(\s*)\n/g : /:\s*\n(\s*)pass\b/g;
    re.lastIndex = Math.max(0, start);
    const m = re.exec(text);
    if (m) {
      const offset = lang === 'cpp' ? m.index + m[0].length - 1 : m.index + m[0].length - 4;
      const pos = doc.positionAt(offset);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
  } catch (e) {
    vscode.window.showErrorMessage(`生成代码失败：${(e as Error).message}`);
  }
}

// ---------------- 题单筛选 / 随机

async function setRatingFilter() {
  const presets: { label: string; min: number; max: number }[] = [
    { label: '全部', min: 0, max: 4000 },
    { label: '< 1200', min: 0, max: 1200 },
    { label: '1200 – 1400', min: 1200, max: 1400 },
    { label: '1400 – 1600', min: 1400, max: 1600 },
    { label: '1600 – 1800', min: 1600, max: 1800 },
    { label: '1800 – 2000', min: 1800, max: 2000 },
    { label: '2000 – 2200', min: 2000, max: 2200 },
    { label: '2200 – 2400', min: 2200, max: 2400 },
    { label: '2400 – 2600', min: 2400, max: 2600 },
    { label: '≥ 2600', min: 2600, max: 4000 },
  ];
  const f = store.filter;
  const planMeta = store.studyPlanMeta();
  type Item = vscode.QuickPickItem & { action: string; min?: number; max?: number };
  const items: Item[] = [
    ...presets.map((p) => ({
      label: `${f.min === p.min && f.max === p.max ? '$(check) ' : ''}${p.label}`,
      action: 'range',
      min: p.min,
      max: p.max,
    })),
    { label: '$(edit) 自定义区间…', action: 'custom' },
    { label: '', kind: vscode.QuickPickItemKind.Separator, action: '' },
    {
      label: `$(book) 按 0x3F 算法题单筛选…`,
      description: planMeta ? `${planMeta.order} ${planMeta.name}` : '全部题库',
      action: 'studyPlan',
    },
    {
      label: `$(tag) 按算法类别筛选（已选 ${(f.tagIds ?? []).length} 个）…`,
      description: (f.tagIds ?? []).map((id) => store.tagName(id)).filter(Boolean).join('、') || '全部类别',
      action: 'tags',
    },
    { label: `${f.hideSolved ? '$(check) ' : ''}隐藏已通过题目`, action: 'hideSolved' },
    { label: `${f.hidePremium ? '$(check) ' : ''}隐藏会员题`, action: 'hidePremium' },
    {
      label: planMeta
        ? `分组方式：${f.studyPlanGroupMode === 'section' ? '按题单章节' : '按难度分'}（点击切换）`
        : `分组方式：${f.groupMode === 'rating' ? '按难度分' : '按竞赛'}（点击切换）`,
      action: 'group',
    },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: 'lc-rating 题单筛选' });
  if (!pick) {
    return;
  }
  switch (pick.action) {
    case 'studyPlan':
      await setStudyPlanFilter();
      break;
    case 'tags':
      await setTagFilter();
      break;
    case 'range':
      await store.updateFilter({ min: pick.min!, max: pick.max! });
      break;
    case 'custom': {
      const v = await vscode.window.showInputBox({
        title: '自定义难度分区间',
        prompt: '格式：最小值-最大值，例如 1700-1900（右开区间）',
        value: `${f.min}-${f.max}`,
        validateInput: (s) => (/^\s*\d+\s*-\s*\d+\s*$/.test(s) ? undefined : '格式应为 1700-1900'),
      });
      if (v) {
        const [a, b] = v.split('-').map((x) => parseInt(x.trim(), 10));
        await store.updateFilter({ min: Math.min(a, b), max: Math.max(a, b) });
      }
      break;
    }
    case 'hideSolved':
      await store.updateFilter({ hideSolved: !f.hideSolved });
      break;
    case 'hidePremium':
      await store.updateFilter({ hidePremium: !f.hidePremium });
      break;
    case 'group':
      if (planMeta) {
        await store.updateFilter({
          studyPlanGroupMode: f.studyPlanGroupMode === 'section' ? 'rating' : 'section',
        });
      } else {
        await store.updateFilter({ groupMode: f.groupMode === 'rating' ? 'contest' : 'rating' });
      }
      break;
  }
}

async function setStudyPlanFilter() {
  const curKey = store.filter.studyPlanKey ?? '';
  type PlanPick = vscode.QuickPickItem & { planKey?: string };
  const items: PlanPick[] = [
    {
      label: `${curKey === '' ? '$(check) ' : ''}全部题库（不按题单筛选）`,
      description: '查看完整 lc-rating 难度分题库',
      planKey: '',
    },
    {
      label: '灵茶山艾府 (0x3F) 算法题单 · 按推荐顺序排列',
      kind: vscode.QuickPickItemKind.Separator,
    },
    ...STUDY_PLANS.map((p): PlanPick => ({
      label: `${curKey === p.key ? '$(check) ' : ''}${p.order} ${p.name}`,
      description: p.subtitle,
      planKey: p.key,
    })),
  ];

  const pick = await vscode.window.showQuickPick(items, {
    title: '选择算法题单（灵茶山艾府 0x3F 整理）',
    placeHolder: '输入关键词搜索题单，例如：滑动窗口、二分、动态规划、图论',
    matchOnDescription: true,
  });
  if (!pick || pick.planKey === undefined) {
    return;
  }

  await store.updateFilter({ studyPlanKey: pick.planKey });
  if (!pick.planKey) {
    return;
  }
  const meta = store.studyPlanMeta(pick.planKey);
  try {
    await vscode.window.withProgress(
      { location: { viewId: 'lcHelper.problemset' }, title: `加载「${meta?.name ?? pick.planKey}」题单` },
      () => store.loadStudyPlan(pick.planKey!, false),
    );
  } catch (e) {
    vscode.window.showErrorMessage(`加载题单失败：${(e as Error).message}`);
  }
}

interface TagPickItem extends vscode.QuickPickItem {
  tagId: string;
}

async function setTagFilter() {
  if (!store.loaded) {
    await loadProblemset(false);
  }
  const allTags = store.tagsWithCounts();
  if (!allTags.length) {
    vscode.window.showWarningMessage('当前题单暂无标签数据，请尝试刷新题单。');
    return;
  }

  let matchMode: 'any' | 'all' = store.filter.tagMatchMode ?? 'any';
  const selectedSet = new Set(store.filter.tagIds ?? []);

  // 已选中的标签排在前面，其余按题数降序
  const sorted = [...allTags].sort((a, b) => {
    const sa = Number(selectedSet.has(a.tag.id));
    const sb = Number(selectedSet.has(b.tag.id));
    return sb - sa || b.totalCount - a.totalCount;
  });

  const items: TagPickItem[] = sorted.map(({ tag, totalCount, rangeCount }) => ({
    tagId: tag.id,
    label: tag.zh || tag.en,
    description: tag.en && tag.zh ? tag.en : undefined,
    detail:
      store.filter.min > 0 || store.filter.max < 4000 || store.filter.hideSolved
        ? `当前区间 ${rangeCount} 题 · 全题单 ${totalCount} 题`
        : `共 ${totalCount} 题`,
  }));

  const qp = vscode.window.createQuickPick<TagPickItem>();
  qp.canSelectMany = true;
  qp.matchOnDescription = true;
  qp.matchOnDetail = false;
  qp.placeholder = '输入中英文搜索类别（如：动态规划 / dp / 二分 / 滑动窗口），空格勾选多个，回车确认';
  qp.items = items;
  qp.selectedItems = items.filter((it) => selectedSet.has(it.tagId));

  const modeBtn = (): vscode.QuickInputButton => ({
    iconPath: new vscode.ThemeIcon(matchMode === 'all' ? 'layers-active' : 'layers'),
    tooltip:
      matchMode === 'all'
        ? '当前：同时包含所有已选类别（AND）— 点击切换为「任一匹配（OR）」'
        : '当前：包含任一已选类别（OR）— 点击切换为「同时包含（AND）」',
  });
  const clearBtn: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('clear-all'),
    tooltip: '清空全部已选类别',
  };

  let toggleBtnRef = modeBtn();
  const refreshHeader = () => {
    toggleBtnRef = modeBtn();
    const modeText = matchMode === 'all' ? '同时包含 AND' : '任一匹配 OR';
    qp.title = `按算法类别筛选（可多选 · 当前模式：${modeText}，点右上角图标可切换/清空）`;
    qp.buttons = [toggleBtnRef, clearBtn];
  };
  refreshHeader();

  qp.onDidTriggerButton((btn) => {
    if (btn === clearBtn) {
      qp.selectedItems = [];
    } else if (btn === toggleBtnRef) {
      matchMode = matchMode === 'any' ? 'all' : 'any';
      refreshHeader();
    }
  });

  qp.onDidAccept(async () => {
    const chosen = qp.selectedItems.map((i) => i.tagId);
    qp.hide();
    await store.updateFilter({ tagIds: chosen, tagMatchMode: matchMode });
  });
  qp.onDidHide(() => qp.dispose());
  qp.show();
}

async function randomProblem() {
  if (!store.loaded) {
    await loadProblemset(false);
  }
  if (store.filter.studyPlanKey && !store.activeStudyPlan()) {
    await store.loadStudyPlan(store.filter.studyPlanKey, false).catch(() => undefined);
  }
  const ref = store.randomRef();
  if (!ref) {
    vscode.window.showInformationMessage('当前筛选条件下没有未通过的题目了 🎉，换个题单或区间试试？');
    return;
  }
  preview.show(ref);
  const ratingText = ref.rating !== undefined ? `（难度分 ${Math.round(ref.rating)}）` : '';
  const a = await vscode.window.showInformationMessage(
    `随机抽到：${ref.id}. ${ref.title}${ratingText}`,
    '生成代码',
    '再抽一道',
  );
  if (a === '生成代码') {
    generateCode(ref);
  } else if (a === '再抽一道') {
    randomProblem();
  }
}

// ---------------- 收藏

async function resolveCurrentEditorRef(): Promise<ProblemRef | undefined> {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc) {
    return undefined;
  }
  const meta = parseLcHeader(doc.getText(new vscode.Range(0, 0, 5, 0)));
  if (!meta) {
    return undefined;
  }
  const rated = (meta.id ? store.byId(meta.id) : undefined) ?? (meta.slug ? store.bySlug(meta.slug) : undefined);
  if (rated) {
    return refOf(rated);
  }
  if (meta.slug) {
    const q = await client.question(meta.slug);
    return { id: q.questionFrontendId, slug: q.titleSlug, title: q.translatedTitle || q.title };
  }
  return meta.id ? resolveRef(meta.id) : undefined;
}

async function addFavorite(ref?: ProblemRef) {
  if (!ref) {
    const v = await vscode.window.showInputBox({
      title: '收藏题目',
      prompt: '输入题号、slug 或题目链接',
      placeHolder: '例如：862、two-sum',
    });
    if (!v) {
      return;
    }
    try {
      ref = await resolveRef(v);
    } catch (e) {
      vscode.window.showErrorMessage(`查找题目失败：${(e as Error).message}`);
      return;
    }
    if (!ref) {
      vscode.window.showWarningMessage(`找不到题目：${v}`);
      return;
    }
  }
  if (store.isFavorite(ref.id, ref.slug)) {
    vscode.window.setStatusBarMessage(`已在收藏列表中：${ref.id}. ${ref.title}`, 3000);
    return;
  }
  await store.addFavorite(ref);
  vscode.window.setStatusBarMessage(`已收藏：${ref.id}. ${ref.title}`, 3000);
}

async function removeFavorite(ref?: ProblemRef) {
  if (!ref) {
    return;
  }
  await store.removeFavorite(ref.id, ref.slug);
  vscode.window.setStatusBarMessage(`已取消收藏：${ref.id}. ${ref.title}`, 3000);
}

async function toggleFavorite(ref?: ProblemRef) {
  if (!ref) {
    ref = await resolveCurrentEditorRef();
  }
  if (!ref) {
    await addFavorite(undefined);
    return;
  }
  const added = await store.toggleFavorite(ref);
  vscode.window.setStatusBarMessage(
    added ? `已收藏：${ref.id}. ${ref.title}` : `已取消收藏：${ref.id}. ${ref.title}`,
    3000,
  );
}

async function clearFavorites() {
  if (!store.favorites.length) {
    return;
  }
  const ok = await vscode.window.showWarningMessage(
    `确定清空全部 ${store.favorites.length} 道收藏题目？`,
    { modal: true },
    '清空',
  );
  if (ok) {
    await store.clearFavorites();
  }
}

async function randomFavorite() {
  const favs = store.favorites;
  if (!favs.length) {
    vscode.window.showInformationMessage('收藏列表为空，先收藏几道题吧。');
    return;
  }
  const unsolved = favs.filter((f) => !store.isSolved(f.id, f.slug));
  const pool = unsolved.length ? unsolved : favs;
  const f = pool[Math.floor(Math.random() * pool.length)];
  const rated = store.byId(f.id) ?? store.bySlug(f.slug);
  const ref: ProblemRef = { id: f.id, slug: f.slug, title: f.title, rating: f.rating ?? rated?.rating };
  preview.show(ref);
  const ratingText = ref.rating !== undefined ? `（难度分 ${Math.round(ref.rating)}）` : '';
  const a = await vscode.window.showInformationMessage(
    `从收藏列表抽到：${ref.id}. ${ref.title}${ratingText}`,
    '生成代码',
    '再抽一道',
  );
  if (a === '生成代码') {
    generateCode(ref);
  } else if (a === '再抽一道') {
    randomFavorite();
  }
}

// ---------------- 智能推题（按薄弱大类 + P75 [-100, +200]）

async function ensureAllPlansLoaded(): Promise<boolean> {
  if (!store.loaded) {
    await loadProblemset(false);
  }
  // 优先从本地磁盘秒恢复缓存
  store.hydrateStudyPlansFromDisk();
  if (store.loadedStudyPlanCount > 0) {
    // 若有缺失或过期题单，后台静默补齐/更新，不阻塞当前展示
    void store.prefetchAllStudyPlansInBackground(false);
    return true;
  }
  // 仅首次无任何本地缓存时等待拉取
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: '首次加载 12 份 0x3F 题单到本地缓存…' },
      (p) =>
        store.loadAllStudyPlans((done, total) => {
          p.report({ message: `${done} / ${total}` });
        }),
    );
    return store.loadedStudyPlanCount > 0;
  } catch (e) {
    vscode.window.showErrorMessage(`加载题单失败：${(e as Error).message}`);
    return false;
  }
}

async function smartRecommendCommand(forcedPlanKey?: string) {
  if (!(await ensureAllPlansLoaded())) {
    return;
  }
  const res = smartRecommend(store, forcedPlanKey);
  if (!res) {
    vscode.window.showInformationMessage('所有大类中的有难度分题目都已刷完 🎉，太强了！');
    return;
  }
  const { ref, category, targetRating, config: cfg } = res;
  preview.show(ref);
  const ratingText = ref.rating !== undefined ? `${Math.round(ref.rating)}` : '无';
  const probText = forcedPlanKey ? '指定大类' : `权重 ${(category.probability * 100).toFixed(1)}%`;
  const msg = `智能推题：${ref.id}. ${ref.title}（难度分 ${ratingText}）｜${category.meta.order} ${category.meta.name}（已过 ${category.solvedCount}/${category.totalCount}，${probText}，P${cfg.percentile}=${Math.round(category.effectiveBaseline)} → 目标 ${targetRating}）`;
  const action = await vscode.window.showInformationMessage(msg, '生成代码', '再推一道', '大类画像');
  if (action === '生成代码') {
    generateCode(ref);
  } else if (action === '再推一道') {
    smartRecommendCommand(forcedPlanKey);
  } else if (action === '大类画像') {
    showCategoryStatsCommand();
  }
}

async function showCategoryStatsCommand() {
  if (!(await ensureAllPlansLoaded())) {
    return;
  }
  const { globalBaseline, stats, config: cfg } = computeCategoryStats(store);
  const sorted = [...stats].sort((a, b) => b.probability - a.probability || a.solvedCount - b.solvedCount);

  const lastUpdated = store.studyPlanLastUpdated;
  const updatedText = lastUpdated ? `本地缓存于 ${new Date(lastUpdated).toLocaleDateString('zh-CN')}` : '后台缓存中';
  const loadedCount = store.loadedStudyPlanCount;

  type StatPick = vscode.QuickPickItem & { action: 'auto' | 'settings' | 'refresh' | 'plan'; planKey?: string };
  const items: StatPick[] = [
    {
      label: '$(sparkle) 按大类权重自动智能推题',
      description: `全局 P${cfg.percentile} = ${Math.round(globalBaseline)} · 采样 [-${cfg.lowOffset}, +${cfg.highOffset}]`,
      detail: `权重参数 α=${cfg.categorySmoothing}, β=${cfg.categoryExponent} · 高斯 σ=${cfg.gaussianSigma}, Top-${cfg.topK}`,
      action: 'auto',
    },
    {
      label: '$(settings-gear) 调整智能推题参数…',
      description: '修改分位点 / 采样区间 / 权重系数 / 高斯核 σ / Top-K',
      action: 'settings',
    },
    {
      label: '$(refresh) 后台刷新 12 份题单数据',
      description: `${updatedText}（已缓存 ${loadedCount}/${STUDY_PLANS.length} 份，默认每 7 天后台自动更新）`,
      action: 'refresh',
    },
    {
      label: '12 个算法大类进度与抽中概率（点击可直接在该大类智能推题）',
      kind: vscode.QuickPickItemKind.Separator,
      action: 'auto',
    },
    ...sorted.map((s): StatPick => {
      const doneAll = s.unsolvedRatedCount === 0;
      const ownText =
        s.ownBaseline !== undefined
          ? `本类 P${cfg.percentile}=${Math.round(s.ownBaseline)}（${s.solvedRatedCount}题）`
          : '本类暂无已过有分题';
      const base = Math.round(s.effectiveBaseline);
      return {
        label: `${doneAll ? '$(pass-filled) ' : ''}${s.meta.order} ${s.meta.name}`,
        description: doneAll
          ? `已刷完（${s.solvedCount}/${s.totalCount}）· 概率 0%`
          : `抽中概率 ${(s.probability * 100).toFixed(1)}% · 已过 ${s.solvedCount}/${s.totalCount}`,
        detail: doneAll
          ? `${ownText}`
          : `${ownText} → 基准 ${base}（采样 ${base - cfg.lowOffset}–${base + cfg.highOffset}，剩余有分题 ${s.unsolvedRatedCount} 道）`,
        action: 'plan',
        planKey: s.meta.key,
      };
    }),
  ];

  const pick = await vscode.window.showQuickPick(items, {
    title: `算法大类进度与难度画像（全局 P${cfg.percentile} = ${Math.round(globalBaseline)}）`,
    placeHolder: '选择「自动智能推题」、调整参数，或点击任意大类在该类内智能推题',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!pick) {
    return;
  }
  if (pick.action === 'auto') {
    await smartRecommendCommand();
  } else if (pick.action === 'settings') {
    await configureRecommendParams();
  } else if (pick.action === 'refresh') {
    vscode.window.setStatusBarMessage('正在后台刷新 12 份 0x3F 题单缓存…', 4000);
    store.prefetchAllStudyPlansInBackground(true).then(() => {
      vscode.window.setStatusBarMessage('12 份 0x3F 题单本地缓存已更新', 4000);
    });
  } else if (pick.planKey) {
    await smartRecommendCommand(pick.planKey);
  }
}

async function configureRecommendParams() {
  type ParamSpec = {
    key: keyof RecommendConfig;
    label: string;
    detail: string;
    def: number;
    min: number;
    max: number;
    integer?: boolean;
  };
  const specs: ParamSpec[] = [
    { key: 'percentile', label: '基础难度分位点 (P)', detail: '取已通过题目的第 P 分位难度作为基准（范围 1–99）', def: 75, min: 1, max: 99, integer: true },
    { key: 'lowOffset', label: '向下采样偏移 (lowOffset)', detail: '目标难度低于基准难度的最大分差（范围 0–1000）', def: 100, min: 0, max: 1000, integer: true },
    { key: 'highOffset', label: '向上采样偏移 (highOffset)', detail: '目标难度高于基准难度的最大分差（范围 0–1000）', def: 200, min: 0, max: 1000, integer: true },
    { key: 'categorySmoothing', label: '大类权重平滑系数 (α)', detail: '权重 = (1 - 完成率) / (已过题数 + α)^β；越小越偏向少刷大类（范围 0.1–100）', def: 5, min: 0.1, max: 100 },
    { key: 'categoryExponent', label: '大类权重衰减指数 (β)', detail: '0=只看剩余比例，越大越强烈偏向薄弱大类（范围 0–3）', def: 1, min: 0, max: 3 },
    { key: 'gaussianSigma', label: '题目接近度高斯核 (σ)', detail: '越小越严格贴近采样目标难度（范围 1–500）', def: 60, min: 1, max: 500 },
    { key: 'topK', label: '候选池大小 (Top-K)', detail: '从最接近目标难度的前 K 题中按分抽取；1=始终选最近一题（范围 1–50）', def: 8, min: 1, max: 50, integer: true },
    { key: 'defaultBaseline', label: '无做题默认基础难度', detail: '尚无已通过有分题目时的默认难度分（范围 800–3000）', def: 1400, min: 800, max: 3000, integer: true },
  ];

  while (true) {
    const cur = getRecommendConfig();
    type Item = vscode.QuickPickItem & { action: 'param' | 'reset' | 'openSettings' | 'back'; spec?: ParamSpec };
    const items: Item[] = [
      ...specs.map((spec): Item => ({
        label: `${spec.label}`,
        description: `当前：${cur[spec.key]}（默认 ${spec.def}）`,
        detail: spec.detail,
        action: 'param',
        spec,
      })),
      { label: '', kind: vscode.QuickPickItemKind.Separator, action: 'back' },
      { label: '$(arrow-left) 返回大类进度画像（查看最新概率）', action: 'back' },
      { label: '$(discard) 恢复全部默认参数', action: 'reset' },
      { label: '$(settings-gear) 在编辑器设置页中打开', action: 'openSettings' },
    ];
    const pick = await vscode.window.showQuickPick(items, {
      title: '智能推题参数配置（点击任意项修改，实时生效）',
      placeHolder: '选择要修改的参数',
    });
    if (!pick) {
      return;
    }
    if (pick.action === 'back') {
      await showCategoryStatsCommand();
      return;
    }
    if (pick.action === 'openSettings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:zhanyu.leetcode-cn-helper recommend');
      return;
    }
    const cfg = vscode.workspace.getConfiguration('lcHelper.recommend');
    if (pick.action === 'reset') {
      for (const s of specs) {
        await cfg.update(s.key, undefined, vscode.ConfigurationTarget.Global);
      }
      vscode.window.setStatusBarMessage('已恢复智能推题默认参数', 3000);
      continue;
    }
    if (pick.spec) {
      const s = pick.spec;
      const raw = await vscode.window.showInputBox({
        title: `修改 ${s.label}`,
        prompt: `${s.detail}（默认 ${s.def}）`,
        value: String(cur[s.key]),
        validateInput: (text) => {
          const n = Number(text.trim());
          if (!text.trim() || !Number.isFinite(n)) {
            return '请输入有效数字';
          }
          if (s.integer && !Number.isInteger(n)) {
            return '请输入整数';
          }
          if (n < s.min || n > s.max) {
            return `请输入 ${s.min} 到 ${s.max} 之间的数值`;
          }
          return undefined;
        },
      });
      if (raw !== undefined) {
        await cfg.update(s.key, Number(raw.trim()), vscode.ConfigurationTarget.Global);
      }
    }
  }
}
