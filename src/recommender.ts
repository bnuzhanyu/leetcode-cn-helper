import * as vscode from 'vscode';
import { ProblemStore, STUDY_PLANS, StudyPlanData, StudyPlanMeta, StudyPlanProblem, StudyPlanSection } from './problemStore';
import { ProblemRef } from './views';

export interface RecommendConfig {
  /** 基础难度分位点 (1–99)，默认 75 */
  percentile: number;
  /** 向下采样偏移量，默认 100 */
  lowOffset: number;
  /** 向上采样偏移量，默认 200 */
  highOffset: number;
  /** 大类权重平滑系数 α，默认 5 */
  categorySmoothing: number;
  /** 大类权重衰减指数 β，默认 1 */
  categoryExponent: number;
  /** 题目接近度高斯核 σ，默认 60 */
  gaussianSigma: number;
  /** 候选 Top-K 数量，默认 8 */
  topK: number;
  /** 无已过有分题时的默认基础难度，默认 1400 */
  defaultBaseline: number;
}

export interface CategoryProblem {
  problem: StudyPlanProblem;
  rating?: number;
  premium: boolean;
  solved: boolean;
}

export interface CategoryStat {
  meta: StudyPlanMeta;
  totalCount: number;
  solvedCount: number;
  unsolvedRatedCount: number;
  solvedRatedCount: number;
  /** 本大类已通过有难度分题目的分位点（无数据则为 undefined） */
  ownBaseline?: number;
  /** 结合全局分位点平滑后的基础难度 */
  effectiveBaseline: number;
  /** 大类抽中权重与归一化概率 [0, 1] */
  weight: number;
  probability: number;
  unsolvedRated: CategoryProblem[];
}

export interface RecommendResult {
  ref: ProblemRef;
  category: CategoryStat;
  globalBaseline: number;
  targetRating: number;
  config: RecommendConfig;
}

function clamp(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, v));
}

export function getRecommendConfig(): RecommendConfig {
  const cfg = vscode.workspace.getConfiguration('lcHelper.recommend');
  return {
    percentile: clamp(cfg.get<number>('percentile', 75), 1, 99, 75),
    lowOffset: clamp(cfg.get<number>('lowOffset', 100), 0, 1000, 100),
    highOffset: clamp(cfg.get<number>('highOffset', 200), 0, 1000, 200),
    categorySmoothing: clamp(cfg.get<number>('categorySmoothing', 5), 0.1, 100, 5),
    categoryExponent: clamp(cfg.get<number>('categoryExponent', 1), 0, 3, 1),
    gaussianSigma: clamp(cfg.get<number>('gaussianSigma', 60), 1, 500, 60),
    topK: Math.round(clamp(cfg.get<number>('topK', 8), 1, 50, 8)),
    defaultBaseline: clamp(cfg.get<number>('defaultBaseline', 1400), 800, 3000, 1400),
  };
}

/** 线性插值计算分位数（p ∈ [0, 1]） */
export function percentile(sortedValues: number[], p: number): number | undefined {
  const n = sortedValues.length;
  if (n === 0) {
    return undefined;
  }
  if (n === 1) {
    return sortedValues[0];
  }
  const idx = (n - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) {
    return sortedValues[lo];
  }
  return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (idx - lo);
}

/**
 * 三角分布采样 Triangular(min, mode, max)
 */
export function sampleTriangular(min: number, mode: number, max: number): number {
  if (max <= min) {
    return mode;
  }
  const clampedMode = Math.min(max, Math.max(min, mode));
  const u = Math.random();
  const fc = (clampedMode - min) / (max - min);
  if (u < fc) {
    return min + Math.sqrt(u * (max - min) * (clampedMode - min));
  }
  return max - Math.sqrt((1 - u) * (max - min) * (max - clampedMode));
}

const flattenedPlanCache = new WeakMap<StudyPlanData, StudyPlanProblem[]>();

function getUniquePlanProblems(plan: StudyPlanData): StudyPlanProblem[] {
  const cached = flattenedPlanCache.get(plan);
  if (cached) {
    return cached;
  }
  const seen = new Set<string>();
  const out: StudyPlanProblem[] = [];
  const walk = (sections: StudyPlanSection[]) => {
    for (const sec of sections) {
      for (const p of sec.problems ?? []) {
        if (!seen.has(p.id)) {
          seen.add(p.id);
          out.push(p);
        }
      }
      if (sec.children?.length) {
        walk(sec.children);
      }
    }
  };
  walk(plan.children ?? []);
  flattenedPlanCache.set(plan, out);
  return out;
}

function collectUniqueProblems(store: ProblemStore, plan: StudyPlanData): CategoryProblem[] {
  const unique = getUniquePlanProblems(plan);
  const out: CategoryProblem[] = [];
  const hidePremium = store.filter.hidePremium;
  for (const p of unique) {
    const { rating, premium } = store.resolveStudyPlanProblem(p);
    if (hidePremium && premium) {
      continue;
    }
    out.push({
      problem: p,
      rating,
      premium,
      solved: store.isSolved(p.id, p.slug),
    });
  }
  return out;
}

export function computeGlobalBaseline(store: ProblemStore, cfg: RecommendConfig): number {
  const ratings = store.problems
    .filter((p) => store.isSolved(p.id, p.titleSlug) && Number.isFinite(p.rating))
    .map((p) => p.rating)
    .sort((a, b) => a - b);
  return percentile(ratings, cfg.percentile / 100) ?? cfg.defaultBaseline;
}

export function computeCategoryStats(
  store: ProblemStore,
  cfg = getRecommendConfig(),
): { globalBaseline: number; stats: CategoryStat[]; config: RecommendConfig } {
  const globalBaseline = computeGlobalBaseline(store, cfg);
  const pRatio = cfg.percentile / 100;
  const stats: CategoryStat[] = [];

  for (const meta of STUDY_PLANS) {
    const plan = store.studyPlan(meta.key);
    if (!plan) {
      continue;
    }
    const all = collectUniqueProblems(store, plan);
    const totalCount = all.length;
    let solvedCount = 0;
    const solvedRatings: number[] = [];
    const unsolvedRated: CategoryProblem[] = [];

    for (const item of all) {
      if (item.solved) {
        solvedCount++;
        if (item.rating !== undefined) {
          solvedRatings.push(item.rating);
        }
      } else if (item.rating !== undefined) {
        unsolvedRated.push(item);
      }
    }

    solvedRatings.sort((a, b) => a - b);
    const ownBaseline = percentile(solvedRatings, pRatio);
    // 本类样本不足 3 题时，与全局分位点平滑混合，避免单题偏差过大
    const alpha = Math.min(solvedRatings.length, 3) / 3;
    const effectiveBaseline =
      ownBaseline !== undefined ? alpha * ownBaseline + (1 - alpha) * globalBaseline : globalBaseline;

    const remainingRatio = totalCount > 0 ? Math.max(0, 1 - solvedCount / totalCount) : 0;
    const denom = Math.pow(solvedCount + cfg.categorySmoothing, cfg.categoryExponent);
    const weight = unsolvedRated.length > 0 && denom > 0 ? remainingRatio / denom : 0;

    stats.push({
      meta,
      totalCount,
      solvedCount,
      unsolvedRatedCount: unsolvedRated.length,
      solvedRatedCount: solvedRatings.length,
      ownBaseline,
      effectiveBaseline,
      weight,
      probability: 0,
      unsolvedRated,
    });
  }

  const totalWeight = stats.reduce((acc, s) => acc + s.weight, 0);
  if (totalWeight > 0) {
    for (const s of stats) {
      s.probability = s.weight / totalWeight;
    }
  }
  return { globalBaseline, stats, config: cfg };
}

function pickWeighted<T>(items: { item: T; weight: number }[]): T | undefined {
  const total = items.reduce((acc, x) => acc + x.weight, 0);
  if (total <= 0) {
    return undefined;
  }
  let r = Math.random() * total;
  for (const x of items) {
    r -= x.weight;
    if (r <= 0) {
      return x.item;
    }
  }
  return items[items.length - 1]?.item;
}

/**
 * 智能推题：
 * 1. 按各大类做题数与完成度加权采样一个未刷完的大类（做的少的大类概率大，刷完的概率为 0）；
 * 2. 以该大类已过题目的 P 分位难度为基准，在 [base - lowOffset, base + highOffset] 三角分布采样目标难度；
 * 3. 用高斯核对候选未通过题目按难度接近度打分，从 Top-K 中按分加权抽出一道题。
 */
export function smartRecommend(
  store: ProblemStore,
  forcedPlanKey?: string,
  cfg = getRecommendConfig(),
): RecommendResult | undefined {
  const { globalBaseline, stats } = computeCategoryStats(store, cfg);
  let chosen: CategoryStat | undefined;

  if (forcedPlanKey) {
    chosen = stats.find((s) => s.meta.key === forcedPlanKey && s.unsolvedRatedCount > 0);
  } else {
    chosen = pickWeighted(
      stats.filter((s) => s.weight > 0).map((s) => ({ item: s, weight: s.weight })),
    );
  }

  if (!chosen || chosen.unsolvedRated.length === 0) {
    return undefined;
  }

  const base = chosen.effectiveBaseline;
  const targetRating = Math.round(sampleTriangular(base - cfg.lowOffset, base, base + cfg.highOffset));
  const twoSigmaSq = 2 * cfg.gaussianSigma * cfg.gaussianSigma;

  const scored = chosen.unsolvedRated
    .map((entry) => {
      const diff = (entry.rating ?? base) - targetRating;
      const score = Math.exp(-(diff * diff) / twoSigmaSq);
      return { entry, dist: Math.abs(diff), score };
    })
    .sort((a, b) => a.dist - b.dist);

  const topK = scored.slice(0, cfg.topK);
  const picked =
    pickWeighted(topK.map((x) => ({ item: x.entry, weight: x.score }))) ??
    topK[Math.floor(Math.random() * topK.length)]?.entry;

  if (!picked) {
    return undefined;
  }

  return {
    ref: {
      id: picked.problem.id,
      slug: picked.problem.slug,
      title: picked.problem.title,
      rating: picked.rating,
    },
    category: chosen,
    globalBaseline,
    targetRating,
    config: cfg,
  };
}
