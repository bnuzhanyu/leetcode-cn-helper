import * as vscode from 'vscode';
import { FavoriteProblem, ProblemStore, RatedProblem, ratingColor, StudyPlanProblem, StudyPlanSection } from './problemStore';
import { AuthManager } from './auth';

export interface ProblemRef {
  id: string;
  slug: string;
  title: string;
  rating?: number;
}

export function refOf(p: RatedProblem): ProblemRef {
  return { id: p.id, slug: p.titleSlug, title: p.title, rating: p.rating };
}

export function refOfStudyPlan(p: StudyPlanProblem, rating?: number): ProblemRef {
  return { id: p.id, slug: p.slug, title: p.title, rating };
}

interface StudyPlanEntry {
  problem: StudyPlanProblem;
  rating?: number;
  premium: boolean;
}

interface FilteredSection {
  section: StudyPlanSection;
  children: FilteredSection[];
  problems: StudyPlanEntry[];
  totalCount: number;
  solvedCount: number;
}

type Node =
  | { kind: 'group'; key: string; label: string; problems: RatedProblem[] }
  | { kind: 'problem'; problem: RatedProblem }
  | { kind: 'spSection'; planKey: string; sec: FilteredSection }
  | { kind: 'spGroup'; planKey: string; key: string; label: string; items: StudyPlanEntry[] }
  | { kind: 'spProblem'; nodeId: string; entry: StudyPlanEntry }
  | { kind: 'info'; label: string; command?: vscode.Command; icon?: string };

const RATING_ICON: Record<string, vscode.ThemeColor> = {};
function ratingThemeIcon(r: number): vscode.ThemeIcon {
  // 用固定的主题色近似难度分颜色
  const key = ratingColor(r);
  const map: Record<string, string> = {
    '#8c8c8c': 'disabledForeground',
    '#52c41a': 'charts.green',
    '#13c2c2': 'terminal.ansiCyan',
    '#1677ff': 'charts.blue',
    '#722ed1': 'charts.purple',
    '#fa8c16': 'charts.orange',
    '#f5222d': 'charts.red',
    '#a8071a': 'errorForeground',
  };
  RATING_ICON[key] ??= new vscode.ThemeColor(map[key] ?? 'foreground');
  return new vscode.ThemeIcon('circle-large-outline', RATING_ICON[key]);
}

export class ProblemsetProvider implements vscode.TreeDataProvider<Node> {
  private _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  error: string | undefined;

  constructor(private store: ProblemStore) {
    store.onDidChange(() => this._onDidChange.fire());
  }

  refresh() {
    this._onDidChange.fire();
  }

  private buildFilteredSections(sections: StudyPlanSection[]): FilteredSection[] {
    const out: FilteredSection[] = [];
    for (const section of sections) {
      const children = this.buildFilteredSections(section.children ?? []);
      const problems: StudyPlanEntry[] = [];
      for (const p of section.problems ?? []) {
        if (this.store.matchStudyPlanProblem(p)) {
          const { rating, premium } = this.store.resolveStudyPlanProblem(p);
          problems.push({ problem: p, rating, premium });
        }
      }
      // 统计当前章节子树内去重后的总题数与已通过数
      const uniqueIds = new Map<string, string>();
      const collect = (secProblems: StudyPlanEntry[], secChildren: FilteredSection[]) => {
        for (const e of secProblems) {
          uniqueIds.set(e.problem.id, e.problem.slug);
        }
        for (const c of secChildren) {
          collect(c.problems, c.children);
        }
      };
      collect(problems, children);
      if (uniqueIds.size === 0) {
        continue;
      }
      let solvedCount = 0;
      for (const [id, slug] of uniqueIds) {
        if (this.store.isSolved(id, slug)) {
          solvedCount++;
        }
      }
      out.push({ section, children, problems, totalCount: uniqueIds.size, solvedCount });
    }
    return out;
  }

  getTreeItem(n: Node): vscode.TreeItem {
    if (n.kind === 'info') {
      const it = new vscode.TreeItem(n.label);
      it.command = n.command;
      if (n.icon) {
        it.iconPath = new vscode.ThemeIcon(n.icon);
      }
      return it;
    }
    if (n.kind === 'group') {
      const solved = n.problems.filter((p) => this.store.isSolved(p.id, p.titleSlug)).length;
      const it = new vscode.TreeItem(n.label, vscode.TreeItemCollapsibleState.Collapsed);
      it.id = `group:${n.key}`;
      it.description = `${solved} / ${n.problems.length}`;
      it.iconPath = new vscode.ThemeIcon(solved === n.problems.length && solved > 0 ? 'pass-filled' : 'folder');
      return it;
    }
    if (n.kind === 'spSection') {
      const { section, solvedCount, totalCount } = n.sec;
      const it = new vscode.TreeItem(section.title, vscode.TreeItemCollapsibleState.Collapsed);
      it.id = `spsec:${n.planKey}:${section.id}`;
      it.description = `${solvedCount} / ${totalCount}`;
      it.iconPath = new vscode.ThemeIcon(solvedCount === totalCount && solvedCount > 0 ? 'pass-filled' : 'folder');
      return it;
    }
    if (n.kind === 'spGroup') {
      const solved = n.items.filter((e) => this.store.isSolved(e.problem.id, e.problem.slug)).length;
      const it = new vscode.TreeItem(n.label, vscode.TreeItemCollapsibleState.Collapsed);
      it.id = `spgrp:${n.planKey}:${n.key}`;
      it.description = `${solved} / ${n.items.length}`;
      it.iconPath = new vscode.ThemeIcon(solved === n.items.length && solved > 0 ? 'pass-filled' : 'folder');
      return it;
    }
    if (n.kind === 'spProblem') {
      const { problem: p, rating, premium } = n.entry;
      const solved = this.store.isSolved(p.id, p.slug);
      const fav = this.store.isFavorite(p.id, p.slug);
      const it = new vscode.TreeItem(`${p.id}. ${p.title}`);
      it.id = n.nodeId;
      const descParts: string[] = [];
      if (fav) {
        descParts.push('★');
      }
      if (rating !== undefined) {
        descParts.push(`${Math.round(rating)}`);
      }
      if (p.note) {
        descParts.push(p.note);
      }
      if (premium) {
        descParts.push('🔒');
      }
      it.description = descParts.join(' · ');
      it.iconPath = solved
        ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'))
        : rating !== undefined
          ? ratingThemeIcon(rating)
          : new vscode.ThemeIcon('circle-large-outline', new vscode.ThemeColor('disabledForeground'));
      it.contextValue = fav ? 'problem_fav' : 'problem';
      const rated = this.store.byId(p.id) ?? this.store.bySlug(p.slug);
      const tags = (rated?.tagIds ?? []).map((t) => this.store.tagName(t)).filter(Boolean);
      const md = new vscode.MarkdownString(
        [
          `**${p.id}. ${p.title}**${fav ? ' ★ 已收藏' : ''}`,
          ``,
          `难度分：**${rating !== undefined ? Math.round(rating) : '无'}**${solved ? ' ✅ 已通过' : ''}`,
          p.note ? `备注：${p.note}` : '',
          tags.length ? `标签：${tags.join('、')}` : '',
        ]
          .filter((l) => l !== '')
          .join('\n\n'),
      );
      it.tooltip = md;
      it.command = { command: 'lcHelper.preview', title: '查看题目', arguments: [refOfStudyPlan(p, rating)] };
      return it;
    }
    const p = n.problem;
    const solved = this.store.isSolved(p.id, p.titleSlug);
    const fav = this.store.isFavorite(p.id, p.titleSlug);
    const it = new vscode.TreeItem(`${p.id}. ${p.title}`);
    it.id = `p:${p.id}`;
    it.description = `${fav ? '★ · ' : ''}${Math.round(p.rating)}${p.premium ? ' 🔒' : ''}`;
    it.iconPath = solved ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green')) : ratingThemeIcon(p.rating);
    it.contextValue = fav ? 'problem_fav' : 'problem';
    const contest = this.store.contest(p.contestId);
    const tags = p.tagIds.map((t) => this.store.tagName(t)).filter(Boolean);
    const md = new vscode.MarkdownString(
      [
        `**${p.id}. ${p.title}**${fav ? ' ★ 已收藏' : ''}`,
        ``,
        `难度分：**${Math.round(p.rating)}**${solved ? ' ✅ 已通过' : ''}`,
        contest ? `竞赛：${contest.title}` : '',
        tags.length ? `标签：${tags.join('、')}` : '',
      ]
        .filter((l) => l !== '')
        .join('\n\n'),
    );
    it.tooltip = md;
    it.command = { command: 'lcHelper.preview', title: '查看题目', arguments: [refOf(p)] };
    return it;
  }

  getChildren(n?: Node): Node[] {
    if (n?.kind === 'group') {
      return n.problems.map((p) => ({ kind: 'problem', problem: p }));
    }
    if (n?.kind === 'spSection') {
      const childNodes: Node[] = n.sec.children.map((c) => ({ kind: 'spSection', planKey: n.planKey, sec: c }));
      const probNodes: Node[] = n.sec.problems.map((entry, idx) => ({
        kind: 'spProblem',
        nodeId: `sp:${n.planKey}:${n.sec.section.id}:${entry.problem.id}:${idx}`,
        entry,
      }));
      return [...childNodes, ...probNodes];
    }
    if (n?.kind === 'spGroup') {
      return n.items.map((entry, idx) => ({
        kind: 'spProblem',
        nodeId: `spg:${n.planKey}:${n.key}:${entry.problem.id}:${idx}`,
        entry,
      }));
    }
    if (n) {
      return [];
    }
    if (!this.store.loaded) {
      if (this.error) {
        return [
          { kind: 'info', label: `加载失败：${this.error}`, icon: 'error' },
          { kind: 'info', label: '点击重试', icon: 'refresh', command: { command: 'lcHelper.refreshProblemset', title: '' } },
        ];
      }
      return [{ kind: 'info', label: '正在加载 lc-rating 题单…', icon: 'loading~spin' }];
    }
    const f = this.store.filter;
    const planMeta = this.store.studyPlanMeta();
    const tagNames = (f.tagIds ?? []).map((id) => this.store.tagName(id)).filter(Boolean);
    const modeLabel = f.tagMatchMode === 'all' ? '同时包含' : '任一匹配';
    const tagHeader: Node = {
      kind: 'info',
      label: tagNames.length
        ? `类别（${modeLabel}）：${tagNames.join('、')}`
        : '类别：全部（点击多选筛选算法标签）',
      icon: 'tag',
      command: { command: 'lcHelper.setTagFilter', title: '' },
    };

    if (planMeta) {
      const plan = this.store.activeStudyPlan();
      const planHeader: Node = {
        kind: 'info',
        label: `题单：${planMeta.order} ${planMeta.name}（点击切换 / 清空）`,
        icon: 'book',
        command: { command: 'lcHelper.setStudyPlanFilter', title: '' },
      };
      if (!plan) {
        if (this.store.studyPlanError) {
          return [
            planHeader,
            { kind: 'info', label: `题单加载失败：${this.store.studyPlanError}`, icon: 'error' },
            { kind: 'info', label: '点击重试', icon: 'refresh', command: { command: 'lcHelper.refreshProblemset', title: '' } },
          ];
        }
        return [planHeader, { kind: 'info', label: `正在加载「${planMeta.name}」题单…`, icon: 'loading~spin' }];
      }
      const matched = this.store.filteredStudyPlanProblems();
      const header: Node = {
        kind: 'info',
        label: `区间 ${f.min}–${f.max >= 4000 ? '∞' : f.max}${f.hideSolved ? ' · 隐藏已通过' : ''}${f.hidePremium ? ' · 隐藏会员题' : ''}（${matched.length} 题）`,
        icon: 'filter',
        command: { command: 'lcHelper.setRatingFilter', title: '' },
      };
      if (f.studyPlanGroupMode === 'rating') {
        const size = vscode.workspace.getConfiguration('lcHelper').get<number>('ratingBucketSize', 100);
        const buckets = new Map<number, StudyPlanEntry[]>();
        const unrated: StudyPlanEntry[] = [];
        for (const e of matched) {
          if (e.rating === undefined) {
            unrated.push(e);
          } else {
            const b = Math.floor(e.rating / size) * size;
            const arr = buckets.get(b) ?? [];
            arr.push(e);
            buckets.set(b, arr);
          }
        }
        const groups: Node[] = [...buckets.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([b, items]): Node => {
            items.sort((x, y) => (x.rating ?? 0) - (y.rating ?? 0));
            return { kind: 'spGroup', planKey: planMeta.key, key: `r${b}`, label: `${b} – ${b + size - 1}`, items };
          });
        if (unrated.length) {
          groups.push({ kind: 'spGroup', planKey: planMeta.key, key: 'unrated', label: '无难度分', items: unrated });
        }
        return [planHeader, header, tagHeader, ...groups];
      }
      const sections = this.buildFilteredSections(plan.children ?? []);
      return [
        planHeader,
        header,
        tagHeader,
        ...sections.map((sec): Node => ({ kind: 'spSection', planKey: planMeta.key, sec })),
      ];
    }

    const list = this.store.filtered();
    const planHeader: Node = {
      kind: 'info',
      label: '题单：全部题库（点击按 0x3F 题单筛选）',
      icon: 'book',
      command: { command: 'lcHelper.setStudyPlanFilter', title: '' },
    };
    const header: Node = {
      kind: 'info',
      label: `区间 ${f.min}–${f.max >= 4000 ? '∞' : f.max}${f.hideSolved ? ' · 隐藏已通过' : ''}${f.hidePremium ? ' · 隐藏会员题' : ''}（${list.length} 题）`,
      icon: 'filter',
      command: { command: 'lcHelper.setRatingFilter', title: '' },
    };
    if (f.groupMode === 'contest') {
      const byContest = new Map<string, RatedProblem[]>();
      for (const p of list) {
        const arr = byContest.get(p.contestId) ?? [];
        arr.push(p);
        byContest.set(p.contestId, arr);
      }
      const groups = [...byContest.entries()]
        .map(([cid, ps]) => {
          const c = this.store.contest(cid);
          const order = c?.problemIds ?? [];
          ps.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
          return { c, cid, ps };
        })
        .sort((a, b) => (b.c?.time ?? 0) - (a.c?.time ?? 0));
      return [
        planHeader,
        header,
        tagHeader,
        ...groups.map((g): Node => ({ kind: 'group', key: `c${g.cid}`, label: g.c?.title ?? `竞赛 ${g.cid}`, problems: g.ps })),
      ];
    }
    const size = vscode.workspace.getConfiguration('lcHelper').get<number>('ratingBucketSize', 100);
    const buckets = new Map<number, RatedProblem[]>();
    for (const p of list) {
      const b = Math.floor(p.rating / size) * size;
      const arr = buckets.get(b) ?? [];
      arr.push(p);
      buckets.set(b, arr);
    }
    return [
      planHeader,
      header,
      tagHeader,
      ...[...buckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([b, ps]): Node => {
          ps.sort((x, y) => x.rating - y.rating);
          return { kind: 'group', key: `r${b}`, label: `${b} – ${b + size - 1}`, problems: ps };
        }),
    ];
  }
}

export type AccountNode =
  | { kind: 'item'; item: vscode.TreeItem }
  | { kind: 'favoriteFolder' }
  | { kind: 'favorite'; fav: FavoriteProblem };

export class AccountProvider implements vscode.TreeDataProvider<AccountNode> {
  private _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  constructor(private auth: AuthManager, private store: ProblemStore) {
    auth.onDidChange(() => this._onDidChange.fire());
    store.onDidChange(() => this._onDidChange.fire());
  }

  getTreeItem(n: AccountNode): vscode.TreeItem {
    if (n.kind === 'item') {
      return n.item;
    }
    if (n.kind === 'favoriteFolder') {
      const count = this.store.favorites.length;
      const it = new vscode.TreeItem(
        '收藏列表',
        count > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
      );
      it.id = 'account:favorites';
      it.iconPath = new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'));
      it.description = `${count} 题`;
      it.contextValue = 'favoriteFolder';
      return it;
    }
    const f = n.fav;
    const rated = this.store.byId(f.id) ?? this.store.bySlug(f.slug);
    const rating = f.rating ?? rated?.rating;
    const solved = this.store.isSolved(f.id, f.slug);
    const it = new vscode.TreeItem(`${f.id}. ${f.title}`);
    it.id = `fav:${f.id}:${f.slug}`;
    it.description = rating !== undefined ? `${Math.round(rating)}` : '';
    it.iconPath = solved
      ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'))
      : rating !== undefined
        ? ratingThemeIcon(rating)
        : new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'));
    it.contextValue = 'favoriteProblem';
    const tags = (rated?.tagIds ?? []).map((t) => this.store.tagName(t)).filter(Boolean);
    const addedDate = new Date(f.addedAt).toLocaleDateString('zh-CN');
    const md = new vscode.MarkdownString(
      [
        `**${f.id}. ${f.title}** ★`,
        ``,
        `难度分：**${rating !== undefined ? Math.round(rating) : '无'}**${solved ? ' ✅ 已通过' : ''}`,
        tags.length ? `标签：${tags.join('、')}` : '',
        `收藏于：${addedDate}`,
      ]
        .filter((l) => l !== '')
        .join('\n\n'),
    );
    it.tooltip = md;
    const ref: ProblemRef = { id: f.id, slug: f.slug, title: f.title, rating };
    it.command = { command: 'lcHelper.preview', title: '查看题目', arguments: [ref] };
    return it;
  }

  getChildren(n?: AccountNode): AccountNode[] {
    if (n?.kind === 'favoriteFolder') {
      const favs = this.store.favorites;
      if (!favs.length) {
        const empty = new vscode.TreeItem('暂无收藏（点击按题号添加）');
        empty.iconPath = new vscode.ThemeIcon('add');
        empty.command = { command: 'lcHelper.addFavorite', title: '' };
        return [{ kind: 'item', item: empty }];
      }
      return favs.map((fav) => ({ kind: 'favorite', fav }));
    }
    if (n) {
      return [];
    }
    const u = this.auth.user;
    if (!u?.isSignedIn) {
      return [];
    }
    const items: AccountNode[] = [];
    const push = (item: vscode.TreeItem) => items.push({ kind: 'item', item });

    const slug = u.userSlug || u.username;
    const label = u.realName && u.realName !== slug ? `${u.realName} (@${slug})` : `@${slug}`;
    const user = new vscode.TreeItem(label);
    user.iconPath = new vscode.ThemeIcon('account');
    user.description = u.isPremium ? 'PLUS 会员' : '点击打开主页';
    user.tooltip = `https://leetcode.cn/u/${slug}/`;
    user.command = {
      command: 'vscode.open',
      title: '',
      arguments: [vscode.Uri.parse(`https://leetcode.cn/u/${slug}/`)],
    };
    push(user);

    const acAll = Math.max(this.store.solvedCount, u.acStats?.total ?? 0);
    const rated = this.store.problems;
    const acRated = rated.filter((p) => this.store.isSolved(p.id, p.titleSlug)).length;
    const stat = new vscode.TreeItem(`已通过 ${acAll} 题`);
    stat.iconPath = new vscode.ThemeIcon('pass');
    stat.description = rated.length ? `题单内 ${acRated} / ${rated.length}` : '';
    if (u.acStats) {
      stat.tooltip = `简单 ${u.acStats.easy} · 中等 ${u.acStats.medium} · 困难 ${u.acStats.hard}（已同步标记 ${this.store.solvedCount} 题）`;
    }
    push(stat);

    const sync = new vscode.TreeItem('同步 AC 状态');
    sync.iconPath = new vscode.ThemeIcon('sync');
    sync.command = { command: 'lcHelper.syncStatus', title: '' };
    push(sync);

    const relogin = new vscode.TreeItem('切换账号 / 重新登录');
    relogin.iconPath = new vscode.ThemeIcon('sign-in');
    relogin.command = { command: 'lcHelper.login', title: '' };
    push(relogin);

    const search = new vscode.TreeItem('搜索题目');
    search.iconPath = new vscode.ThemeIcon('search');
    search.command = { command: 'lcHelper.search', title: '' };
    push(search);

    const rnd = new vscode.TreeItem('随机抽题');
    rnd.iconPath = new vscode.ThemeIcon('debug-restart');
    rnd.command = { command: 'lcHelper.randomProblem', title: '' };
    push(rnd);

    const smart = new vscode.TreeItem('智能推题');
    smart.iconPath = new vscode.ThemeIcon('sparkle', new vscode.ThemeColor('charts.purple'));
    smart.description = '按薄弱大类 + P75';
    smart.tooltip = '按各大类已刷题数（少者优先）及已过题目 75 分位难度 [-100, +200] 分布智能推题';
    smart.command = { command: 'lcHelper.smartRecommend', title: '' };
    push(smart);

    const profile = new vscode.TreeItem('大类进度画像');
    profile.iconPath = new vscode.ThemeIcon('graph');
    profile.description = '12 大类权重';
    profile.tooltip = '查看 12 个 0x3F 算法大类的做题数、75 分位难度与抽中概率';
    profile.command = { command: 'lcHelper.showCategoryStats', title: '' };
    push(profile);

    items.push({ kind: 'favoriteFolder' });
    return items;
  }
}
