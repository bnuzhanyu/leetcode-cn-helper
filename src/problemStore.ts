import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { getJsonRace, LeetCodeClient } from './api';

const SELF_PROBLEMSET_URL = 'https://fastly.jsdelivr.net/gh/bnuzhanyu/leetcode-cn-helper@data/problemset';
const SELF_RAW_PROBLEMSET_URL = 'https://raw.githubusercontent.com/bnuzhanyu/leetcode-cn-helper/data/problemset';
const COMMUNITY_PROBLEMSET_URL = 'https://huxulm.github.io/lc-rating/problemset';
const COMMUNITY_MIRROR_PROBLEMSET_URL = 'https://fastly.jsdelivr.net/gh/huxulm/lc-rating@main/apps/web/public/problemset';

const SELF_STUDYPLAN_URL = 'https://fastly.jsdelivr.net/gh/bnuzhanyu/leetcode-cn-helper@data/studyplan';
const SELF_RAW_STUDYPLAN_URL = 'https://raw.githubusercontent.com/bnuzhanyu/leetcode-cn-helper/data/studyplan';
const COMMUNITY_STUDYPLAN_URL = 'https://huxulm.github.io/lc-rating/studyplan';
const COMMUNITY_MIRROR_STUDYPLAN_URL = 'https://fastly.jsdelivr.net/gh/huxulm/lc-rating@main/apps/web/public/studyplan';

interface OfflineSnapshot {
  generatedAt: number;
  problemset: {
    problems: Record<string, RatedProblem>;
    contests: Record<string, Contest>;
    tags: Record<string, Tag>;
    solutions: Record<string, Solution>;
  };
  studyplans: Record<string, StudyPlanData>;
}

export interface RatedProblem {
  id: string; // 前端题号
  title: string;
  titleSlug: string;
  rating: number;
  premium: boolean;
  contestId: string;
  solutionId?: string;
  tagIds: string[];
}

export interface Contest {
  id: string;
  title: string;
  titleSlug: string;
  time: number;
  problemIds: string[];
}

export interface Tag {
  id: string;
  zh: string;
  en: string;
}

export interface Solution {
  id: string;
  title: string;
  titleSlug: string;
  problemId: string;
}

export interface StudyPlanMeta {
  key: string;
  order: string;
  name: string;
  subtitle: string;
}

export const STUDY_PLANS: StudyPlanMeta[] = [
  { key: 'sliding_window', order: '01', name: '滑动窗口', subtitle: '定长 / 不定长窗口 · 双指针' },
  { key: 'binary_search', order: '02', name: '二分查找', subtitle: '二分查找 · 二分答案 · 第K小' },
  { key: 'monotonic_stack', order: '03', name: '单调栈', subtitle: '矩形面积 · 贡献法 · 最小字典序' },
  { key: 'grid', order: '04', name: '网格图', subtitle: '网格 DFS / BFS · 综合应用' },
  { key: 'bitwise_operations', order: '05', name: '位运算', subtitle: '拆位 · 试填 · 恒等式 · LogTrick' },
  { key: 'graph', order: '06', name: '图论算法', subtitle: '拓扑排序 · 最短路 · 生成树 · 网络流' },
  { key: 'dynamic_programming', order: '07', name: '动态规划', subtitle: '背包 · 状态机 · 区间 · 状压 · 数位 · 树形' },
  { key: 'data_structure', order: '08', name: '数据结构', subtitle: '前缀和 · 堆 · 并查集 · 树状数组 · 线段树' },
  { key: 'math', order: '09', name: '数学', subtitle: '数论 · 组合 · 概率期望 · 博弈 · 几何' },
  { key: 'greedy', order: '10', name: '贪心', subtitle: '反悔 · 区间 · 字典序 · 构造 · 思维' },
  { key: 'trees', order: '11', name: '树和二叉树', subtitle: '链表 · 二叉树 · LCA · 回溯' },
  { key: 'string', order: '12', name: '字符串', subtitle: 'KMP · Z 函数 · Manacher · 哈希 · AC 自动机' },
];

export interface StudyPlanProblem {
  id: string;
  title: string;
  slug: string;
  src?: string;
  score: number | null;
  isPremium?: boolean;
  note?: string;
}

export interface StudyPlanSection {
  id: string;
  title: string;
  problems: StudyPlanProblem[];
  children: StudyPlanSection[];
  summary?: string;
}

export interface StudyPlanData {
  title: string;
  src?: string;
  last_update?: string;
  children: StudyPlanSection[];
  summary?: string;
}

interface StudyPlanCacheFile {
  fetchedAt: number;
  data: StudyPlanData;
}

interface CacheFile {
  fetchedAt: number;
  problems: Record<string, RatedProblem>;
  contests: Record<string, Contest>;
  tags: Record<string, Tag>;
  solutions: Record<string, Solution>;
}

export interface Filter {
  min: number;
  max: number;
  hideSolved: boolean;
  hidePremium: boolean;
  groupMode: 'rating' | 'contest';
  tagIds: string[];
  tagMatchMode: 'any' | 'all';
  studyPlanKey: string;
  studyPlanGroupMode: 'section' | 'rating';
}

const DEFAULT_FILTER: Filter = {
  min: 0,
  max: 4000,
  hideSolved: false,
  hidePremium: true,
  groupMode: 'rating',
  tagIds: [],
  tagMatchMode: 'any',
  studyPlanKey: '',
  studyPlanGroupMode: 'section',
};
const STATUS_KEY = 'lcHelper.status';
const FILTER_KEY = 'lcHelper.filter';
const FAVORITES_KEY = 'lcHelper.favorites';
const ONE_WEEK = 7 * 24 * 3600 * 1000;

export interface FavoriteProblem {
  id: string;
  slug: string;
  title: string;
  rating?: number;
  addedAt: number;
}

/** 题号 -> 状态（ac / notac） */
export type StatusMap = Record<string, string>;

export class ProblemStore {
  private data: CacheFile | undefined;
  private slugIndex = new Map<string, RatedProblem>();
  private studyPlans = new Map<string, StudyPlanData>();
  private studyPlanFetchedAt = new Map<string, number>();
  private studyPlanLoading = new Map<string, Promise<StudyPlanData>>();
  private bgPrefetching: Promise<void> | undefined;
  private offlineSnapshotCache: OfflineSnapshot | null | undefined;
  studyPlanError: string | undefined;
  private _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;
  status: StatusMap;
  filter: Filter;
  private _favorites: FavoriteProblem[];
  loading: Promise<void> | undefined;

  constructor(private ctx: vscode.ExtensionContext) {
    this.status = ctx.globalState.get<StatusMap>(STATUS_KEY) ?? {};
    this.filter = { ...DEFAULT_FILTER, ...(ctx.globalState.get<Filter>(FILTER_KEY) ?? {}) };
    this._favorites = ctx.globalState.get<FavoriteProblem[]>(FAVORITES_KEY) ?? [];
  }

  get favorites(): FavoriteProblem[] {
    return this._favorites;
  }

  isFavorite(id: string, slug?: string): boolean {
    return this._favorites.some((f) => f.id === id || (!!slug && f.slug === slug));
  }

  async addFavorite(item: { id: string; slug: string; title: string; rating?: number }): Promise<void> {
    if (this.isFavorite(item.id, item.slug)) {
      return;
    }
    const rated = this.byId(item.id) ?? this.bySlug(item.slug);
    const entry: FavoriteProblem = {
      id: item.id,
      slug: item.slug,
      title: item.title,
      rating: item.rating ?? rated?.rating,
      addedAt: Date.now(),
    };
    this._favorites = [entry, ...this._favorites];
    await this.ctx.globalState.update(FAVORITES_KEY, this._favorites);
    this._onDidChange.fire();
  }

  async removeFavorite(id: string, slug?: string): Promise<void> {
    const next = this._favorites.filter((f) => f.id !== id && (!slug || f.slug !== slug));
    if (next.length === this._favorites.length) {
      return;
    }
    this._favorites = next;
    await this.ctx.globalState.update(FAVORITES_KEY, this._favorites);
    this._onDidChange.fire();
  }

  async toggleFavorite(item: { id: string; slug: string; title: string; rating?: number }): Promise<boolean> {
    if (this.isFavorite(item.id, item.slug)) {
      await this.removeFavorite(item.id, item.slug);
      return false;
    }
    await this.addFavorite(item);
    return true;
  }

  async clearFavorites(): Promise<void> {
    if (!this._favorites.length) {
      return;
    }
    this._favorites = [];
    await this.ctx.globalState.update(FAVORITES_KEY, this._favorites);
    this._onDidChange.fire();
  }

  private get cachePath() {
    return path.join(this.ctx.globalStorageUri.fsPath, 'lc-rating-cache.json');
  }

  private studyPlanCachePath(key: string) {
    return path.join(this.ctx.globalStorageUri.fsPath, 'studyplan', `${key}.json`);
  }

  studyPlanMeta(key = this.filter.studyPlanKey): StudyPlanMeta | undefined {
    return key ? STUDY_PLANS.find((p) => p.key === key) : undefined;
  }

  activeStudyPlan(): StudyPlanData | undefined {
    const key = this.filter.studyPlanKey;
    return key ? this.studyPlans.get(key) : undefined;
  }

  studyPlan(key: string): StudyPlanData | undefined {
    return this.studyPlans.get(key);
  }

  get loadedStudyPlanCount(): number {
    return this.studyPlans.size;
  }

  get studyPlanLastUpdated(): number | undefined {
    let minTs: number | undefined;
    for (const meta of STUDY_PLANS) {
      const ts = this.studyPlanFetchedAt.get(meta.key);
      if (ts) {
        minTs = minTs === undefined ? ts : Math.min(minTs, ts);
      }
    }
    return minTs;
  }

  private readOfflineSnapshot(): OfflineSnapshot | null {
    if (this.offlineSnapshotCache !== undefined) {
      return this.offlineSnapshotCache;
    }
    try {
      const p = path.join(this.ctx.extensionPath, 'media', 'offline-snapshot.json.gz');
      const gz = fs.readFileSync(p);
      const parsed = JSON.parse(zlib.gunzipSync(gz).toString('utf8')) as OfflineSnapshot;
      this.offlineSnapshotCache = parsed;
      return parsed;
    } catch {
      this.offlineSnapshotCache = null;
      return null;
    }
  }

  /** 快速从本地磁盘缓存（或内置离线快照）恢复题单到内存（不发起网络请求） */
  hydrateStudyPlansFromDisk(): number {
    let count = 0;
    for (const meta of STUDY_PLANS) {
      if (this.studyPlans.has(meta.key)) {
        count++;
        continue;
      }
      try {
        const cached = JSON.parse(fs.readFileSync(this.studyPlanCachePath(meta.key), 'utf8')) as StudyPlanCacheFile;
        if (cached?.data) {
          this.studyPlans.set(meta.key, cached.data);
          this.studyPlanFetchedAt.set(meta.key, cached.fetchedAt ?? 0);
          count++;
          continue;
        }
      } catch {
        /* not cached yet */
      }
      const snap = this.readOfflineSnapshot()?.studyplans?.[meta.key];
      if (snap) {
        this.studyPlans.set(meta.key, snap);
        this.studyPlanFetchedAt.set(meta.key, 0);
        count++;
      }
    }
    return count;
  }

  /** 后台静默预热 / 更新缺失或过期的 12 份题单（并发限流，不阻塞 UI） */
  prefetchAllStudyPlansInBackground(force = false): Promise<void> {
    if (this.bgPrefetching && !force) {
      return this.bgPrefetching;
    }
    this.hydrateStudyPlansFromDisk();
    const targets = STUDY_PLANS.filter((meta) => {
      if (force) {
        return true;
      }
      if (!this.studyPlans.has(meta.key)) {
        return true;
      }
      const ts = this.studyPlanFetchedAt.get(meta.key) ?? 0;
      return Date.now() - ts >= ONE_WEEK;
    });
    if (targets.length === 0) {
      return Promise.resolve();
    }
    const task = (async () => {
      const concurrency = 3;
      let idx = 0;
      const worker = async () => {
        while (idx < targets.length) {
          const meta = targets[idx++];
          await this.fetchStudyPlanToCache(meta.key).catch(() => undefined);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
    })().finally(() => {
      if (this.bgPrefetching === task) {
        this.bgPrefetching = undefined;
      }
    });
    this.bgPrefetching = task;
    return task;
  }

  async loadAllStudyPlans(onProgress?: (done: number, total: number) => void, force = false): Promise<Map<string, StudyPlanData>> {
    if (!force) {
      this.hydrateStudyPlansFromDisk();
    }
    const total = STUDY_PLANS.length;
    let done = 0;
    const result = new Map<string, StudyPlanData>();
    await Promise.all(
      STUDY_PLANS.map(async (meta) => {
        try {
          const data = await this.loadStudyPlan(meta.key, force);
          result.set(meta.key, data);
        } catch {
          const existing = this.studyPlans.get(meta.key);
          if (existing) {
            result.set(meta.key, existing);
          }
        } finally {
          done++;
          onProgress?.(done, total);
        }
      }),
    );
    return result;
  }

  private fetchStudyPlanToCache(key: string): Promise<StudyPlanData> {
    const existing = this.studyPlanLoading.get(key);
    if (existing) {
      return existing;
    }
    const task = (async () => {
      this.studyPlanError = undefined;
      const cacheFile = this.studyPlanCachePath(key);
      try {
        const base = vscode.workspace
          .getConfiguration('lcHelper')
          .get<string>('studyPlanDataUrl', SELF_STUDYPLAN_URL)
          .replace(/\/+$/, '');
        const isDefault = base === SELF_STUDYPLAN_URL || base === COMMUNITY_STUDYPLAN_URL;
        const urls = isDefault
          ? [
              `${SELF_STUDYPLAN_URL}/${key}.json`,
              `${SELF_RAW_STUDYPLAN_URL}/${key}.json`,
              `${COMMUNITY_STUDYPLAN_URL}/${key}.json`,
              `${COMMUNITY_MIRROR_STUDYPLAN_URL}/${key}.json`,
            ]
          : [`${base}/${key}.json`];
        const fresh = await getJsonRace<StudyPlanData>(urls);
        const now = Date.now();
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify({ fetchedAt: now, data: fresh } satisfies StudyPlanCacheFile));
        this.studyPlans.set(key, fresh);
        this.studyPlanFetchedAt.set(key, now);
        this._onDidChange.fire();
        return fresh;
      } catch (e) {
        const cached = this.studyPlans.get(key) ?? this.readOfflineSnapshot()?.studyplans?.[key];
        if (cached) {
          if (!this.studyPlans.has(key)) {
            this.studyPlans.set(key, cached);
            this._onDidChange.fire();
          }
          return cached;
        }
        this.studyPlanError = (e as Error).message;
        this._onDidChange.fire();
        throw e;
      } finally {
        this.studyPlanLoading.delete(key);
      }
    })();
    this.studyPlanLoading.set(key, task);
    return task;
  }

  async loadStudyPlan(key: string, force = false): Promise<StudyPlanData> {
    if (!force) {
      // 1. 优先命中内存缓存（若已过期则立即返回旧数据并在后台静默更新）
      const mem = this.studyPlans.get(key);
      if (mem) {
        const ts = this.studyPlanFetchedAt.get(key) ?? 0;
        if (Date.now() - ts >= ONE_WEEK) {
          void this.fetchStudyPlanToCache(key).catch(() => undefined);
        }
        return mem;
      }
      // 2. 命中本地磁盘缓存（同样采用 stale-while-revalidate）
      try {
        const cached = JSON.parse(fs.readFileSync(this.studyPlanCachePath(key), 'utf8')) as StudyPlanCacheFile;
        if (cached?.data) {
          this.studyPlans.set(key, cached.data);
          this.studyPlanFetchedAt.set(key, cached.fetchedAt ?? 0);
          this._onDidChange.fire();
          if (Date.now() - (cached.fetchedAt ?? 0) >= ONE_WEEK) {
            void this.fetchStudyPlanToCache(key).catch(() => undefined);
          }
          return cached.data;
        }
      } catch {
        /* no cache */
      }
    }
    return this.fetchStudyPlanToCache(key);
  }

  resolveStudyPlanProblem(p: StudyPlanProblem): { rating?: number; premium: boolean; tagIds: string[] } {
    const rated = this.byId(p.id) ?? this.bySlug(p.slug);
    const rating = p.score ?? rated?.rating;
    const premium = p.isPremium ?? rated?.premium ?? false;
    const tagIds = rated?.tagIds ?? [];
    return { rating, premium, tagIds };
  }

  matchStudyPlanProblem(p: StudyPlanProblem): boolean {
    const f = this.filter;
    const { rating, premium, tagIds } = this.resolveStudyPlanProblem(p);
    const hasRatingFilter = f.min > 0 || f.max < 4000;
    if (hasRatingFilter) {
      if (rating === undefined || rating < f.min || rating >= f.max) {
        return false;
      }
    }
    if (f.hidePremium && premium) {
      return false;
    }
    if (f.hideSolved && this.isSolved(p.id, p.slug)) {
      return false;
    }
    const selectedTags = f.tagIds ?? [];
    if (selectedTags.length > 0) {
      const matched =
        f.tagMatchMode === 'all'
          ? selectedTags.every((t) => tagIds.includes(t))
          : selectedTags.some((t) => tagIds.includes(t));
      if (!matched) {
        return false;
      }
    }
    return true;
  }

  filteredStudyPlanProblems(): { problem: StudyPlanProblem; rating?: number; premium: boolean }[] {
    const plan = this.activeStudyPlan();
    if (!plan) {
      return [];
    }
    const seen = new Set<string>();
    const out: { problem: StudyPlanProblem; rating?: number; premium: boolean }[] = [];
    const walk = (sections: StudyPlanSection[]) => {
      for (const sec of sections) {
        for (const p of sec.problems ?? []) {
          if (seen.has(p.id)) {
            continue;
          }
          if (this.matchStudyPlanProblem(p)) {
            seen.add(p.id);
            const { rating, premium } = this.resolveStudyPlanProblem(p);
            out.push({ problem: p, rating, premium });
          }
        }
        if (sec.children?.length) {
          walk(sec.children);
        }
      }
    };
    walk(plan.children ?? []);
    return out;
  }

  get loaded() {
    return !!this.data;
  }

  get problems(): RatedProblem[] {
    return this.data ? Object.values(this.data.problems) : [];
  }

  get contests(): Contest[] {
    return this.data ? Object.values(this.data.contests) : [];
  }

  tagName(id: string): string {
    return this.data?.tags[id]?.zh || this.data?.tags[id]?.en || '';
  }

  /** 返回所有标签及其在当前难度分/会员/已通过筛选下的题目数与总题目数，按总题数降序排列。 */
  tagsWithCounts(): { tag: Tag; totalCount: number; rangeCount: number }[] {
    if (!this.data) {
      return [];
    }
    const totalMap = new Map<string, number>();
    const rangeMap = new Map<string, number>();
    const f = this.filter;
    for (const p of Object.values(this.data.problems)) {
      const inRange =
        p.rating >= f.min &&
        p.rating < f.max &&
        !(f.hidePremium && p.premium) &&
        !(f.hideSolved && this.isSolved(p.id, p.titleSlug));
      for (const tid of p.tagIds ?? []) {
        totalMap.set(tid, (totalMap.get(tid) ?? 0) + 1);
        if (inRange) {
          rangeMap.set(tid, (rangeMap.get(tid) ?? 0) + 1);
        }
      }
    }
    return Object.values(this.data.tags)
      .map((tag) => ({
        tag,
        totalCount: totalMap.get(tag.id) ?? 0,
        rangeCount: rangeMap.get(tag.id) ?? 0,
      }))
      .filter((x) => x.totalCount > 0)
      .sort((a, b) => b.totalCount - a.totalCount);
  }

  contest(id: string): Contest | undefined {
    return this.data?.contests[id];
  }

  solution(id?: string): Solution | undefined {
    return id ? this.data?.solutions[id] : undefined;
  }

  byId(id: string): RatedProblem | undefined {
    return this.data?.problems[id];
  }

  bySlug(slug: string): RatedProblem | undefined {
    return this.slugIndex.get(slug);
  }

  isSolved(id: string, slug?: string) {
    if (this.status[id] === 'ac') {
      return true;
    }
    const s = slug ?? this.data?.problems[id]?.titleSlug;
    return !!s && this.status[`slug:${s}`] === 'ac';
  }

  get solvedCount(): number {
    return Object.entries(this.status).filter(([k, v]) => !k.startsWith('slug:') && v === 'ac').length;
  }

  async load(force = false): Promise<void> {
    if (this.loading) {
      return this.loading;
    }
    this.loading = (async () => {
      try {
        let usedFreshCache = false;
        if (!force && !this.data) {
          try {
            const cached = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as CacheFile;
            this.setData(cached);
            if (Date.now() - cached.fetchedAt < ONE_WEEK) {
              usedFreshCache = true;
            }
          } catch {
            // 首次安装尚无磁盘缓存时，立即加载内置离线快照实现秒开，再在后台静默拉取最新远程数据
            const snap = this.readOfflineSnapshot();
            if (snap?.problemset) {
              this.setData({ fetchedAt: 0, ...snap.problemset });
            }
          }
        }
        if (!usedFreshCache) {
          const base = vscode.workspace
            .getConfiguration('lcHelper')
            .get<string>('problemsetDataUrl', SELF_PROBLEMSET_URL)
            .replace(/\/+$/, '');
          const isDefault = base === SELF_PROBLEMSET_URL || base === COMMUNITY_PROBLEMSET_URL;
          const pickUrls = (file: string) =>
            isDefault
              ? [
                  `${SELF_PROBLEMSET_URL}/${file}`,
                  `${SELF_RAW_PROBLEMSET_URL}/${file}`,
                  `${COMMUNITY_PROBLEMSET_URL}/${file}`,
                  `${COMMUNITY_MIRROR_PROBLEMSET_URL}/${file}`,
                ]
              : [`${base}/${file}`];
          const [problems, contests, tags, solutions] = await Promise.all([
            getJsonRace<Record<string, RatedProblem>>(pickUrls('problems.json')),
            getJsonRace<Record<string, Contest>>(pickUrls('contests.json')),
            getJsonRace<Record<string, Tag>>(pickUrls('tags.json')).catch(() => ({})),
            getJsonRace<Record<string, Solution>>(pickUrls('solutions.json')).catch(() => ({})),
          ]);
          const fresh: CacheFile = { fetchedAt: Date.now(), problems, contests, tags, solutions };
          fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
          fs.writeFileSync(this.cachePath, JSON.stringify(fresh));
          this.setData(fresh);
        }
        if (this.filter.studyPlanKey) {
          await this.loadStudyPlan(this.filter.studyPlanKey, force).catch(() => undefined);
        }
      } catch (e) {
        if (!this.data) {
          throw e;
        }
        // 有旧缓存时静默失败
      } finally {
        this.loading = undefined;
      }
    })();
    return this.loading;
  }

  private setData(d: CacheFile) {
    this.data = d;
    this.slugIndex.clear();
    for (const p of Object.values(d.problems)) {
      this.slugIndex.set(p.titleSlug, p);
    }
    this._onDidChange.fire();
  }

  async syncStatus(client: LeetCodeClient, onProgress?: (msg: string) => void): Promise<number> {
    const { solved } = await client.fetchSolvedProblems(onProgress);
    const map: StatusMap = {};
    for (const p of solved) {
      if (p.frontendId) {
        map[p.frontendId] = 'ac';
      }
      if (p.titleSlug) {
        map[`slug:${p.titleSlug}`] = 'ac';
      }
    }
    this.status = map;
    await this.ctx.globalState.update(STATUS_KEY, map);
    this._onDidChange.fire();
    return solved.length;
  }

  async markSolved(frontendId: string) {
    this.status[frontendId] = 'ac';
    await this.ctx.globalState.update(STATUS_KEY, this.status);
    this._onDidChange.fire();
  }

  async clearStatus() {
    this.status = {};
    await this.ctx.globalState.update(STATUS_KEY, this.status);
    this._onDidChange.fire();
  }

  async updateFilter(patch: Partial<Filter>) {
    this.filter = { ...this.filter, ...patch };
    await this.ctx.globalState.update(FILTER_KEY, this.filter);
    this._onDidChange.fire();
  }

  filtered(): RatedProblem[] {
    const f = this.filter;
    const selectedTags = f.tagIds ?? [];
    return this.problems.filter((p) => {
      if (p.rating < f.min || p.rating >= f.max) {
        return false;
      }
      if (f.hidePremium && p.premium) {
        return false;
      }
      if (f.hideSolved && this.isSolved(p.id, p.titleSlug)) {
        return false;
      }
      if (selectedTags.length > 0) {
        const pTags = p.tagIds ?? [];
        const matched =
          f.tagMatchMode === 'all'
            ? selectedTags.every((t) => pTags.includes(t))
            : selectedTags.some((t) => pTags.includes(t));
        if (!matched) {
          return false;
        }
      }
      return true;
    });
  }

  random(): RatedProblem | undefined {
    const pool = this.filtered().filter((p) => !this.isSolved(p.id, p.titleSlug));
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : undefined;
  }

  randomRef(): { id: string; slug: string; title: string; rating?: number } | undefined {
    if (this.filter.studyPlanKey && this.activeStudyPlan()) {
      const pool = this.filteredStudyPlanProblems().filter((x) => !this.isSolved(x.problem.id, x.problem.slug));
      if (!pool.length) {
        return undefined;
      }
      const picked = pool[Math.floor(Math.random() * pool.length)];
      return {
        id: picked.problem.id,
        slug: picked.problem.slug,
        title: picked.problem.title,
        rating: picked.rating,
      };
    }
    const p = this.random();
    return p ? { id: p.id, slug: p.titleSlug, title: p.title, rating: p.rating } : undefined;
  }
}

export function ratingColor(r: number): string {
  if (r < 1200) return '#8c8c8c';
  if (r < 1400) return '#52c41a';
  if (r < 1600) return '#13c2c2';
  if (r < 1900) return '#1677ff';
  if (r < 2100) return '#722ed1';
  if (r < 2400) return '#fa8c16';
  if (r < 3000) return '#f5222d';
  return '#a8071a';
}
