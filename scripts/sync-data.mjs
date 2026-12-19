#!/usr/bin/env node
/**
 * 独立数据同步脚本（完全不依赖 huxulm.github.io）：
 * 1. 直接从 leetcode.cn GraphQL 拉取灵茶山艾府 (0x3F) 12 篇题单原帖 Markdown 并解析为 studyplan/*.json
 * 2. 直接从 zerotrac/leetcode_problem_rating 拉取最新周赛难度分生成 problemset/problems.json 与 contests.json
 * 3. 可选合并已有或社区的 tags.json / solutions.json
 * 4. 可选生成内置离线兜底快照 (--snapshot media/offline-snapshot.json.gz)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

const PLANS = [
  { key: 'sliding_window', uuid: '0viNMK', fallbackTitle: '滑动窗口与双指针（定长/不定长/单序列/双序列/三指针/分组循环）' },
  { key: 'binary_search', uuid: 'SqopEo', fallbackTitle: '二分算法（二分答案/最小化最大值/最大化最小值/第K小）' },
  { key: 'monotonic_stack', uuid: '9oZFK9', fallbackTitle: '单调栈（矩形面积/贡献法/最小字典序）' },
  { key: 'grid', uuid: 'YiXPXW', fallbackTitle: '网格图（DFS/BFS/综合应用）' },
  { key: 'bitwise_operations', uuid: 'dHn9Vk', fallbackTitle: '位运算（基础/性质/拆位/试填/恒等式/思维）' },
  { key: 'graph', uuid: '01LUak', fallbackTitle: '图论算法（DFS/BFS/拓扑排序/基环树/最短路/最小生成树/网络流）' },
  { key: 'dynamic_programming', uuid: 'tXLS3i', fallbackTitle: '动态规划（入门/背包/划分/状态机/区间/状压/数位/树形/优化）' },
  { key: 'data_structure', uuid: 'mOr1u6', fallbackTitle: '常用数据结构（前缀和/栈/队列/堆/字典树/并查集/树状数组/线段树）' },
  { key: 'math', uuid: 'IYT3ss', fallbackTitle: '数学算法（数论/组合/概率期望/博弈/计算几何/随机算法）' },
  { key: 'greedy', uuid: 'g6KTKL', fallbackTitle: '贪心算法（基本贪心策略/反悔/区间/字典序/数学/思维/构造）' },
  { key: 'trees', uuid: 'K0n2gO', fallbackTitle: '链表、二叉树与回溯（前后指针/快慢指针/DFS/BFS/直径/LCA/一般树）' },
  { key: 'string', uuid: 'SJFwQI', fallbackTitle: '字符串（KMP/Z函数/Manacher/字符串哈希/AC自动机/后缀数组）' },
];

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function fetchJson(url, opts = {}, timeoutMs = 15000) {
  const res = await fetch(url, {
    ...opts,
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': UA, ...(opts.headers || {}) },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchDiscussion(uuid) {
  const query = `query qaQuestion($uuid: ID!) {
    qaQuestion(uuid: $uuid) {
      uuid
      title
      content
      updatedAt
    }
  }`;
  const data = await fetchJson('https://leetcode.cn/graphql/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Referer: `https://leetcode.cn/circle/discuss/${uuid}/`,
      Origin: 'https://leetcode.cn',
    },
    body: JSON.stringify({ query, variables: { uuid } }),
  });
  if (!data?.data?.qaQuestion?.content) {
    throw new Error(`Empty content for discussion ${uuid}`);
  }
  return data.data.qaQuestion;
}

function cleanPlanTitle(rawTitle, fallback) {
  if (!rawTitle) return fallback;
  return rawTitle
    .replace(/^分享[｜|]\s*/, '')
    .replace(/^【[^】]*】\s*/, '')
    .trim() || fallback;
}

/**
 * 解析灵茶山艾府题单 Markdown 为层级结构 StudyPlanData
 */
function parseStudyPlanMarkdown(content, meta, ratingBySlug, updatedAt) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const rootChildren = [];
  // stack elements: { level: number, section: object }
  const stack = [];
  let inCodeFence = false;
  let sectionCounters = new Map();

  const nextSectionId = (parentId) => {
    const k = parentId || 'root';
    const n = (sectionCounters.get(k) || 0) + 1;
    sectionCounters.set(k, n);
    return parentId ? `${parentId}-${n}` : `s${n}`;
  };

  // 匹配: - [739. 每日温度](https://leetcode.cn/problems/daily-temperatures/) 1709 备注...
  const probRe = /^\s*[-*+]\s+\[([^\]\n]+?)\]\(https?:\/\/leetcode\.(?:cn|com)\/problems\/([\w-]+)\/?[^)]*\)(.*)$/;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) {
      continue;
    }

    const heading = line.match(/^(#{2,5})\s+(.+?)\s*$/);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].replace(/#+\s*$/, '').trim();
      while (stack.length && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      const parent = stack.length ? stack[stack.length - 1].section : null;
      const sec = {
        id: nextSectionId(parent?.id),
        title,
        problems: [],
        children: [],
      };
      if (parent) {
        parent.children.push(sec);
      } else {
        rootChildren.push(sec);
      }
      stack.push({ level, section: sec });
      continue;
    }

    const pm = line.match(probRe);
    if (pm && stack.length > 0) {
      const label = pm[1].trim();
      const slug = pm[2].trim();
      let rest = (pm[3] || '').trim();

      // 解析题号与标题: "739. 每日温度" / "LCR 001. 两数相除" / "面试题 01.01. ..."
      const idMatch = label.match(/^((?:LCR|LCP|LCS|面试题)?\s*[\d.]+)\s*[.．、\s]\s*(.+)$/);
      const id = idMatch ? idMatch[1].replace(/\s+/g, ' ').trim() : slug;
      const title = idMatch ? idMatch[2].trim() : label;

      let isPremium = false;
      if (/[（(]\s*会员题\s*[）)]/.test(rest)) {
        isPremium = true;
        rest = rest.replace(/[（(]\s*会员题\s*[）)]/g, '').trim();
      }

      let score = null;
      // 匹配行尾或紧跟的难度分，如 "1709" 或 "约 2000"
      const scoreMatch = rest.match(/^(?:约\s*)?(\d{4})(?:\b|\s|$)/);
      if (scoreMatch) {
        const val = Number(scoreMatch[1]);
        if (val >= 1000 && val <= 4000) {
          score = val;
          rest = rest.slice(scoreMatch[0].length).trim();
        }
      }
      if (score === null && ratingBySlug.has(slug)) {
        score = Math.round(ratingBySlug.get(slug));
      }

      const note = rest.replace(/^[,，;；:：·\-—\s]+/, '').trim();
      const entry = {
        id,
        title,
        slug,
        src: `https://leetcode.cn/problems/${slug}/`,
        score,
        isPremium,
      };
      if (note) {
        entry.note = note;
      }
      stack[stack.length - 1].section.problems.push(entry);
    }
  }

  return {
    title: meta.title,
    src: `https://leetcode.cn/circle/discuss/${meta.uuid}/`,
    last_update: updatedAt ? String(updatedAt).slice(0, 10) : new Date().toISOString().slice(0, 10),
    children: rootChildren,
  };
}

function countProblems(sections) {
  let n = 0;
  for (const s of sections) {
    n += (s.problems || []).length + countProblems(s.children || []);
  }
  return n;
}

async function fetchZerotrac() {
  const urls = [
    'https://zerotrac.github.io/leetcode_problem_rating/data.json',
    'https://raw.githubusercontent.com/zerotrac/leetcode_problem_rating/main/data.json',
  ];
  let lastErr;
  for (const url of urls) {
    try {
      return await fetchJson(url);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function tryFetchJson(url, timeoutMs = 8000) {
  try {
    return await fetchJson(url, {}, timeoutMs);
  } catch {
    return null;
  }
}

async function tryFetchFirst(urls, timeoutMs = 8000) {
  for (const url of urls) {
    const data = await tryFetchJson(url, timeoutMs);
    if (data) return data;
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : path.resolve('data');
  const snapIdx = args.indexOf('--snapshot');
  const snapshotPath = snapIdx >= 0 ? args[snapIdx + 1] : '';

  const problemsetDir = path.join(outDir, 'problemset');
  const studyplanDir = path.join(outDir, 'studyplan');
  fs.mkdirSync(problemsetDir, { recursive: true });
  fs.mkdirSync(studyplanDir, { recursive: true });

  console.log('1/3 Fetching zerotrac ratings...');
  const zerotrac = await fetchZerotrac();
  const ratingBySlug = new Map();
  for (const row of zerotrac) {
    if (row.TitleSlug && Number.isFinite(row.Rating)) {
      ratingBySlug.set(row.TitleSlug, row.Rating);
    }
  }
  console.log(`  Loaded ${zerotrac.length} rated problems from zerotrac.`);

  // 尝试合并已有或社区的 tags / solutions / tagIds 元数据（即便全部不可用也不影响主流程）
  const readLocalJson = (p) => {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null;
    }
  };

  const [existingProblems, existingTags, existingSolutions, existingContests] = await Promise.all([
    readLocalJson(path.join(problemsetDir, 'problems.json')) ??
      tryFetchFirst([
        'https://huxulm.github.io/lc-rating/problemset/problems.json',
        'https://fastly.jsdelivr.net/gh/huxulm/lc-rating@main/apps/web/public/problemset/problems.json',
      ]),
    readLocalJson(path.join(problemsetDir, 'tags.json')) ??
      tryFetchFirst([
        'https://huxulm.github.io/lc-rating/problemset/tags.json',
        'https://fastly.jsdelivr.net/gh/huxulm/lc-rating@main/apps/web/public/problemset/tags.json',
      ]),
    readLocalJson(path.join(problemsetDir, 'solutions.json')) ??
      tryFetchFirst([
        'https://huxulm.github.io/lc-rating/problemset/solutions.json',
        'https://fastly.jsdelivr.net/gh/huxulm/lc-rating@main/apps/web/public/problemset/solutions.json',
      ]),
    readLocalJson(path.join(problemsetDir, 'contests.json')) ??
      tryFetchFirst([
        'https://huxulm.github.io/lc-rating/problemset/contests.json',
        'https://fastly.jsdelivr.net/gh/huxulm/lc-rating@main/apps/web/public/problemset/contests.json',
      ]),
  ]).then((arr) => arr.map((x) => x || {}));

  // 构建 problems.json & contests.json（以 zerotrac 为主源，保留已有 tagIds / solutionId / contest time）
  const problems = { ...existingProblems };
  const contests = { ...existingContests };
  const contestBySlug = new Map();
  for (const c of Object.values(contests)) {
    if (c?.titleSlug) {
      contestBySlug.set(c.titleSlug, c);
    }
  }

  for (const row of zerotrac) {
    const id = String(row.ID);
    const prev = problems[id] || {};
    const cSlug = row.ContestSlug || '';
    let contest = contestBySlug.get(cSlug);
    if (!contest && cSlug) {
      const cid = cSlug;
      contest = {
        id: cid,
        title: row.ContestID_zh || row.ContestID_en || cSlug,
        titleSlug: cSlug,
        time: 0,
        problemIds: [],
      };
      contests[cid] = contest;
      contestBySlug.set(cSlug, contest);
    }
    if (contest && !contest.problemIds.includes(id)) {
      contest.problemIds.push(id);
    }
    problems[id] = {
      id,
      title: row.TitleZH || row.Title || prev.title || row.TitleSlug,
      titleSlug: row.TitleSlug || prev.titleSlug,
      rating: row.Rating,
      premium: prev.premium ?? false,
      contestId: prev.contestId || contest?.id || cSlug,
      ...(prev.solutionId ? { solutionId: prev.solutionId } : {}),
      tagIds: prev.tagIds ?? [],
    };
  }

  fs.writeFileSync(path.join(problemsetDir, 'problems.json'), JSON.stringify(problems));
  fs.writeFileSync(path.join(problemsetDir, 'contests.json'), JSON.stringify(contests));
  fs.writeFileSync(path.join(problemsetDir, 'tags.json'), JSON.stringify(existingTags));
  fs.writeFileSync(path.join(problemsetDir, 'solutions.json'), JSON.stringify(existingSolutions));
  console.log(`  Wrote problemset: ${Object.keys(problems).length} problems, ${Object.keys(contests).length} contests, ${Object.keys(existingTags).length} tags.`);

  console.log('2/3 Fetching 12 0x3F study plans directly from leetcode.cn...');
  const studyplans = {};
  for (const plan of PLANS) {
    const outFile = path.join(studyplanDir, `${plan.key}.json`);
    const prev = readLocalJson(outFile);
    const prevCount = prev ? countProblems(prev.children || []) : 0;
    try {
      const qa = await fetchDiscussion(plan.uuid);
      const parsed = parseStudyPlanMarkdown(
        qa.content,
        { uuid: plan.uuid, title: cleanPlanTitle(qa.title, plan.fallbackTitle) },
        ratingBySlug,
        qa.updatedAt,
      );
      const cnt = countProblems(parsed.children);
      // 防破坏校验：若解析题目数异常暴跌（<20 且低于上次 80%），拒绝覆盖
      if (cnt < 20 || (prevCount > 0 && cnt < prevCount * 0.8)) {
        throw new Error(`Sanity check failed for ${plan.key}: parsed ${cnt} vs prev ${prevCount}`);
      }
      fs.writeFileSync(outFile, JSON.stringify(parsed));
      studyplans[plan.key] = parsed;
      console.log(`  OK ${plan.key.padEnd(20)} (${cnt} problems, updated ${parsed.last_update})`);
    } catch (e) {
      console.error(`  WARN ${plan.key}: ${e.message}`);
      if (prev) {
        studyplans[plan.key] = prev;
      } else {
        throw e;
      }
    }
  }

  if (snapshotPath) {
    console.log(`3/3 Writing gzipped offline snapshot to ${snapshotPath}...`);
    const snapshot = {
      generatedAt: Date.now(),
      problemset: { problems, contests, tags: existingTags, solutions: existingSolutions },
      studyplans,
    };
    fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(snapshot), 'utf8'), { level: 9 });
    fs.writeFileSync(snapshotPath, gz);
    console.log(`  Wrote ${snapshotPath} (${(gz.length / 1024).toFixed(1)} KB gzipped).`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
