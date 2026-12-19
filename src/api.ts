import * as http from 'http';
import * as https from 'https';
import * as tls from 'tls';
import * as zlib from 'zlib';
import * as vscode from 'vscode';
import { URL } from 'url';

export const LC_BASE = 'https://leetcode.cn';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export interface Credential {
  session: string; // LEETCODE_SESSION
  csrf: string; // csrftoken
}

export interface AcStats {
  easy: number;
  medium: number;
  hard: number;
  total: number;
}

export interface UserStatus {
  isSignedIn: boolean;
  username: string;
  realName?: string | null;
  userSlug?: string | null;
  avatar?: string | null;
  isPremium?: boolean;
  acStats?: AcStats;
}

export interface CodeSnippet {
  langSlug: string;
  code: string;
}

export interface QuestionDetail {
  questionId: string;
  questionFrontendId: string;
  title: string;
  translatedTitle?: string | null;
  titleSlug: string;
  difficulty: string;
  isPaidOnly?: boolean;
  content?: string | null;
  translatedContent?: string | null;
  exampleTestcases?: string | null;
  sampleTestCase?: string | null;
  metaData?: string | null;
  codeSnippets?: CodeSnippet[] | null;
  topicTags?: { name: string; slug: string; translatedName?: string | null }[];
  status?: string | null;
}

export interface SearchItem {
  frontendQuestionId: string;
  title: string;
  titleCn?: string | null;
  titleSlug: string;
  difficulty: string;
  paidOnly: boolean;
  status?: string | null; // AC | TRIED | NOT_STARTED
  acRate?: number;
}

export interface SolvedEntry {
  frontendId: string;
  titleSlug?: string;
}

export interface CheckResult {
  state: string;
  status_code?: number;
  status_msg?: string;
  run_success?: boolean;
  lang?: string;
  code_answer?: string[];
  expected_code_answer?: string[];
  code_output?: string[] | string;
  expected_output?: string;
  std_output_list?: string[];
  compare_result?: string;
  total_correct?: number | null;
  total_testcases?: number | null;
  status_runtime?: string;
  status_memory?: string;
  runtime_percentile?: number | null;
  memory_percentile?: number | null;
  compile_error?: string;
  full_compile_error?: string;
  runtime_error?: string;
  full_runtime_error?: string;
  last_testcase?: string;
  correct_answer?: boolean;
  submission_id?: string;
  [k: string]: unknown;
}

export class LcError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

interface RawResponse {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

function getProxyUrl(targetHost: string): string | undefined {
  // leetcode.cn 国内直连最快，不走代理
  if (targetHost === 'leetcode.cn' || targetHost.endsWith('.leetcode.cn')) {
    return undefined;
  }
  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const hostLower = targetHost.toLowerCase();
  if (noProxy.some((p) => p === '*' || hostLower === p || hostLower.endsWith(`.${p.replace(/^\./, '')}`))) {
    return undefined;
  }
  const vsProxy = vscode.workspace.getConfiguration('http').get<string>('proxy', '').trim();
  const raw = vsProxy || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
  return raw.trim() || undefined;
}

function connectViaHttpProxy(proxyUrl: string, targetHost: string, targetPort: number, timeoutMs: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const p = new URL(proxyUrl);
    const req = http.request({
      host: p.hostname,
      port: p.port ? Number(p.port) : p.protocol === 'https:' ? 443 : 80,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: p.username
        ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}` }
        : undefined,
      timeout: timeoutMs,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: targetHost });
      resolve(tlsSocket);
    });
    req.on('timeout', () => req.destroy(new Error('Proxy CONNECT timeout')));
    req.on('error', reject);
    req.end();
  });
}

function doHttpsRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
  proxyUrl?: string,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const port = u.port ? Number(u.port) : 443;
    const send = (socket?: tls.TLSSocket) => {
      const req = https.request(
        {
          method,
          hostname: u.hostname,
          port,
          path: u.pathname + u.search,
          ...(socket ? { createConnection: () => socket } : {}),
          headers: {
            'User-Agent': UA,
            Accept: 'application/json, text/plain, */*',
            'Accept-Encoding': 'gzip, deflate, br',
            ...headers,
            ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body).toString() } : {}),
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            let buf = Buffer.concat(chunks);
            const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
            try {
              if (enc.includes('gzip')) {
                buf = zlib.gunzipSync(buf);
              } else if (enc.includes('br')) {
                buf = zlib.brotliDecompressSync(buf);
              } else if (enc.includes('deflate')) {
                buf = zlib.inflateSync(buf);
              }
            } catch {
              /* fallback to raw buffer */
            }
            resolve({ status: res.statusCode ?? 0, body: buf.toString('utf8'), headers: res.headers });
          });
        },
      );
      req.on('timeout', () => req.destroy(new LcError(`请求超时: ${url}`)));
      req.on('error', reject);
      if (body !== undefined) {
        req.write(body);
      }
      req.end();
    };

    if (proxyUrl) {
      connectViaHttpProxy(proxyUrl, u.hostname, port, timeoutMs).then(send, reject);
    } else {
      send();
    }
  });
}

async function request(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string,
  timeoutMs = 20000,
): Promise<RawResponse> {
  const u = new URL(url);
  const proxy = getProxyUrl(u.hostname);
  if (proxy) {
    try {
      return await doHttpsRequest(method, url, headers, body, timeoutMs, proxy);
    } catch {
      // 代理不可用时自动降级直连
    }
  }
  return doHttpsRequest(method, url, headers, body, timeoutMs);
}

export function getJson<T>(url: string, timeoutMs = 30000): Promise<T> {
  return request('GET', url, {}, undefined, timeoutMs).then((r) => {
    if (r.status !== 200) {
      throw new LcError(`GET ${url} 失败: HTTP ${r.status}`, r.status);
    }
    return JSON.parse(r.body) as T;
  });
}

/** 并行竞速多个镜像地址，取最快成功返回的结果 */
export function getJsonRace<T>(urls: string[], timeoutMs = 20000): Promise<T> {
  if (urls.length <= 1) {
    return getJson<T>(urls[0], timeoutMs);
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let failed = 0;
    let lastErr: unknown;
    for (const url of urls) {
      getJson<T>(url, timeoutMs).then(
        (val) => {
          if (!settled) {
            settled = true;
            resolve(val);
          }
        },
        (err) => {
          failed++;
          lastErr = err;
          if (!settled && failed === urls.length) {
            reject(lastErr);
          }
        },
      );
    }
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LeetCodeClient {
  private credential: Credential | undefined;
  private detailCache = new Map<string, QuestionDetail>();
  private allById: Map<string, SearchItem> | undefined;
  private allBySlug: Map<string, SearchItem> | undefined;
  private allIndexLoading: Promise<void> | undefined;

  setCredential(c: Credential | undefined) {
    this.credential = c;
  }

  get signedIn(): boolean {
    return !!this.credential;
  }

  private headers(referer = `${LC_BASE}/`, json = true): Record<string, string> {
    const h: Record<string, string> = {
      Referer: referer,
      Origin: LC_BASE,
    };
    if (json) {
      h['Content-Type'] = 'application/json';
    }
    if (this.credential) {
      h['Cookie'] = `LEETCODE_SESSION=${this.credential.session}; csrftoken=${this.credential.csrf}`;
      h['x-csrftoken'] = this.credential.csrf;
    }
    return h;
  }

  async graphql<T>(query: string, variables: Record<string, unknown> = {}, endpoint = '/graphql/'): Promise<T> {
    const res = await request('POST', LC_BASE + endpoint, this.headers(), JSON.stringify({ query, variables }));
    if (res.status !== 200) {
      throw new LcError(`GraphQL 请求失败: HTTP ${res.status}`, res.status);
    }
    const json = JSON.parse(res.body);
    if (json.errors?.length) {
      throw new LcError(`GraphQL 错误: ${json.errors.map((e: { message: string }) => e.message).join('; ')}`);
    }
    return json.data as T;
  }

  async userAcStats(userSlug: string): Promise<AcStats | undefined> {
    try {
      const data = await this.graphql<{
        userProfileUserQuestionProgress?: {
          numAcceptedQuestions?: { difficulty: string; count: number }[];
        } | null;
      }>(
        `query userQuestionProgress($userSlug: String!) {
          userProfileUserQuestionProgress(userSlug: $userSlug) {
            numAcceptedQuestions { difficulty count }
          }
        }`,
        { userSlug },
      );
      const arr = data.userProfileUserQuestionProgress?.numAcceptedQuestions;
      if (!arr) {
        return undefined;
      }
      const get = (d: string) => arr.find((x) => x.difficulty === d)?.count ?? 0;
      const easy = get('EASY');
      const medium = get('MEDIUM');
      const hard = get('HARD');
      return { easy, medium, hard, total: easy + medium + hard };
    } catch {
      return undefined;
    }
  }

  async userStatus(cred?: Credential): Promise<UserStatus> {
    const prev = this.credential;
    if (cred) {
      this.credential = cred;
    }
    try {
      const data = await this.graphql<{ userStatus: UserStatus }>(
        'query { userStatus { isSignedIn username realName userSlug avatar isPremium } }',
      );
      const u = data.userStatus;
      if (u.isSignedIn) {
        const slug = u.userSlug || u.username;
        if (slug) {
          u.acStats = await this.userAcStats(slug);
        }
      }
      return u;
    } finally {
      this.credential = prev;
    }
  }

  async search(keyword: string, limit = 30): Promise<SearchItem[]> {
    const query = `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
      problemsetQuestionList(categorySlug: $categorySlug, limit: $limit, skip: $skip, filters: $filters) {
        total
        questions { acRate difficulty frontendQuestionId paidOnly status title titleCn titleSlug }
      }
    }`;
    const data = await this.graphql<{ problemsetQuestionList: { questions: SearchItem[] } }>(query, {
      categorySlug: '',
      skip: 0,
      limit,
      filters: { searchKeywords: keyword },
    });
    return data.problemsetQuestionList?.questions ?? [];
  }

  private async ensureAllIndex(): Promise<void> {
    if (this.allById) {
      return;
    }
    if (!this.allIndexLoading) {
      this.allIndexLoading = (async () => {
        try {
          const res = await request('GET', `${LC_BASE}/api/problems/all/`, this.headers(`${LC_BASE}/problemset/`, false), undefined, 15000);
          if (res.status !== 200) {
            return;
          }
          const data = JSON.parse(res.body) as {
            stat_status_pairs?: {
              stat: { frontend_question_id: string | number; question__title: string; question__title_slug: string };
              difficulty?: { level: number };
              paid_only?: boolean;
              status?: string | null;
            }[];
          };
          const byId = new Map<string, SearchItem>();
          const bySlug = new Map<string, SearchItem>();
          const diffMap: Record<number, string> = { 1: 'EASY', 2: 'MEDIUM', 3: 'HARD' };
          for (const p of data.stat_status_pairs ?? []) {
            const id = String(p.stat.frontend_question_id ?? '').trim();
            const slug = p.stat.question__title_slug ?? '';
            if (!id || !slug) {
              continue;
            }
            const item: SearchItem = {
              frontendQuestionId: id,
              title: p.stat.question__title || slug,
              titleCn: '',
              titleSlug: slug,
              difficulty: diffMap[p.difficulty?.level ?? 0] ?? '',
              paidOnly: !!p.paid_only,
              status: p.status === 'ac' ? 'AC' : null,
            };
            byId.set(id.toLowerCase(), item);
            bySlug.set(slug.toLowerCase(), item);
          }
          this.allById = byId;
          this.allBySlug = bySlug;
        } catch {
          /* ignore */
        } finally {
          this.allIndexLoading = undefined;
        }
      })();
    }
    return this.allIndexLoading;
  }

  /**
   * 在全站题目中精确查找题号、slug 或题目 URL，解决 GraphQL 关键词搜索搜 "1" 等短题号漏掉精确匹配的问题。
   */
  async findExact(input: string): Promise<SearchItem | undefined> {
    const s = input.trim();
    if (!s) {
      return undefined;
    }
    const urlMatch = s.match(/leetcode\.(?:cn|com)\/problems\/([\w-]+)/i);
    if (urlMatch) {
      const q = await this.question(urlMatch[1]).catch(() => undefined);
      if (q) {
        return {
          frontendQuestionId: q.questionFrontendId,
          title: q.title,
          titleCn: q.translatedTitle || q.title,
          titleSlug: q.titleSlug,
          difficulty: q.difficulty.toUpperCase(),
          paidOnly: !!q.isPaidOnly,
          status: q.status,
        };
      }
      return undefined;
    }
    await this.ensureAllIndex();
    const key = s.toLowerCase();
    const hit = this.allById?.get(key) ?? this.allBySlug?.get(key);
    if (!hit) {
      return undefined;
    }
    // 补全中文标题（/api/problems/all/ 中默认是英文标题）
    const q = await this.question(hit.titleSlug).catch(() => undefined);
    if (q) {
      return {
        frontendQuestionId: q.questionFrontendId,
        title: q.title,
        titleCn: q.translatedTitle || q.title,
        titleSlug: q.titleSlug,
        difficulty: q.difficulty.toUpperCase(),
        paidOnly: !!q.isPaidOnly,
        status: q.status,
      };
    }
    return hit;
  }

  async question(titleSlug: string, force = false): Promise<QuestionDetail> {
    if (!force && this.detailCache.has(titleSlug)) {
      return this.detailCache.get(titleSlug)!;
    }
    const query = `query questionData($titleSlug: String!) {
      question(titleSlug: $titleSlug) {
        questionId questionFrontendId title translatedTitle titleSlug difficulty isPaidOnly
        content translatedContent exampleTestcases sampleTestCase metaData status
        codeSnippets { langSlug code }
        topicTags { name slug translatedName }
      }
    }`;
    const data = await this.graphql<{ question: QuestionDetail | null }>(query, { titleSlug });
    if (!data.question) {
      throw new LcError(`找不到题目: ${titleSlug}`);
    }
    this.detailCache.set(titleSlug, data.question);
    return data.question;
  }

  /**
   * 同步当前登录账号的所有已通过（AC）题目。
   * 采用三重通道（userProgressQuestionList -> problemsetQuestionList -> /api/problems/all/）保证兼容与稳定。
   */
  async fetchSolvedProblems(onProgress?: (msg: string) => void): Promise<{ solved: SolvedEntry[]; acStats?: AcStats }> {
    this.requireLogin();
    const u = await this.userStatus();
    if (!u.isSignedIn) {
      throw new LcError('登录状态已失效，请重新登录。', 401);
    }
    const expectedTotal = u.acStats?.total ?? 0;

    // 通道 1：新版个人进度 GraphQL（最快，按 100 条分页）
    try {
      const solved = await this.fetchSolvedViaProgressApi(onProgress);
      if (solved && (solved.length > 0 || expectedTotal === 0)) {
        return { solved, acStats: u.acStats };
      }
    } catch {
      /* fallback to tier 2 */
    }

    // 通道 2：题库列表 GraphQL（filters: { status: "AC" }）
    try {
      const solved = await this.fetchSolvedViaProblemsetApi(onProgress);
      if (solved && (solved.length > 0 || expectedTotal === 0)) {
        return { solved, acStats: u.acStats };
      }
    } catch {
      /* fallback to tier 3 */
    }

    // 通道 3：经典 REST /api/problems/all/
    onProgress?.('正在从全量题库接口同步…');
    const all = await this.allProblems();
    const solved = all
      .filter((p) => p.status?.toLowerCase() === 'ac')
      .map((p) => ({ frontendId: p.frontendId, titleSlug: p.slug }));
    return { solved, acStats: u.acStats };
  }

  private async fetchSolvedViaProgressApi(onProgress?: (msg: string) => void): Promise<SolvedEntry[] | undefined> {
    const query = `query userProgressQuestionList($filters: UserProgressQuestionListInput) {
      userProgressQuestionList(filters: $filters) {
        totalNum
        questions { frontendId titleSlug questionStatus }
      }
    }`;
    const out: SolvedEntry[] = [];
    const limit = 100;
    let skip = 0;
    for (let page = 0; page < 100; page++) {
      const data = await this.graphql<{
        userProgressQuestionList: {
          totalNum: number;
          questions: { frontendId: string; titleSlug: string; questionStatus: string }[];
        } | null;
      }>(query, { filters: { questionStatus: 'SOLVED', skip, limit } });
      const node = data.userProgressQuestionList;
      if (!node) {
        return undefined;
      }
      for (const q of node.questions ?? []) {
        if (!q.questionStatus || q.questionStatus === 'SOLVED' || q.questionStatus.toUpperCase() === 'AC') {
          out.push({ frontendId: q.frontendId, titleSlug: q.titleSlug });
        }
      }
      onProgress?.(`已拉取 ${out.length} / ${node.totalNum} 题…`);
      skip += node.questions?.length ?? 0;
      if (!node.questions?.length || skip >= node.totalNum) {
        break;
      }
    }
    return out;
  }

  private async fetchSolvedViaProblemsetApi(onProgress?: (msg: string) => void): Promise<SolvedEntry[] | undefined> {
    const query = `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
      problemsetQuestionList(categorySlug: $categorySlug, limit: $limit, skip: $skip, filters: $filters) {
        total
        hasMore
        questions { frontendQuestionId titleSlug status }
      }
    }`;
    const out: SolvedEntry[] = [];
    const limit = 100;
    let skip = 0;
    for (let page = 0; page < 100; page++) {
      const data = await this.graphql<{
        problemsetQuestionList: {
          total: number;
          hasMore: boolean;
          questions: { frontendQuestionId: string; titleSlug: string; status: string | null }[];
        } | null;
      }>(query, { categorySlug: '', skip, limit, filters: { status: 'AC' } });
      const node = data.problemsetQuestionList;
      if (!node) {
        return undefined;
      }
      const batch = (node.questions ?? []).filter((q) => q.status?.toUpperCase() === 'AC');
      if (page === 0 && batch.length === 0 && (node.questions?.length ?? 0) > 0) {
        return undefined;
      }
      for (const q of batch) {
        out.push({ frontendId: q.frontendQuestionId, titleSlug: q.titleSlug });
      }
      onProgress?.(`已拉取 ${out.length} / ${node.total} 题…`);
      skip += node.questions?.length ?? 0;
      if (!node.hasMore || !node.questions?.length || skip >= node.total) {
        break;
      }
    }
    return out;
  }

  /** 全量题目列表（经典 REST 接口兜底）。 */
  async allProblems(): Promise<
    { frontendId: string; slug: string; title: string; status: string | null; paidOnly: boolean; level: number }[]
  > {
    const res = await request('GET', `${LC_BASE}/api/problems/all/`, this.headers(`${LC_BASE}/problemset/`, false), undefined, 60000);
    if (res.status !== 200) {
      throw new LcError(`获取题目列表失败: HTTP ${res.status}`, res.status);
    }
    const json = JSON.parse(res.body) as {
      user_name: string;
      stat_status_pairs: {
        stat: { frontend_question_id: string; question__title_slug: string; question__title: string };
        status: string | null;
        paid_only: boolean;
        difficulty: { level: number };
      }[];
    };
    return (json.stat_status_pairs ?? []).map((p) => ({
      frontendId: p.stat.frontend_question_id,
      slug: p.stat.question__title_slug,
      title: p.stat.question__title,
      status: p.status,
      paidOnly: p.paid_only,
      level: p.difficulty.level,
    }));
  }

  private requireLogin() {
    if (!this.credential) {
      throw new LcError('该操作需要先登录 leetcode.cn。', 401);
    }
  }

  private async postJson<T>(path: string, referer: string, payload: unknown): Promise<T> {
    this.requireLogin();
    const res = await request('POST', LC_BASE + path, this.headers(referer), JSON.stringify(payload));
    if (res.status === 403 || res.status === 401) {
      throw new LcError('登录状态已失效或无权限，请重新登录。', res.status);
    }
    if (res.status === 429) {
      throw new LcError('请求过于频繁，请稍后再试。', 429);
    }
    if (res.status !== 200) {
      throw new LcError(`请求失败: HTTP ${res.status} ${res.body.slice(0, 200)}`, res.status);
    }
    return JSON.parse(res.body) as T;
  }

  private async pollCheck(id: string, referer: string, onTick?: (state: string) => void): Promise<CheckResult> {
    for (let i = 0; i < 60; i++) {
      await sleep(i === 0 ? 800 : 1200);
      const res = await request('GET', `${LC_BASE}/submissions/detail/${id}/check/`, this.headers(referer, false));
      if (res.status !== 200) {
        continue;
      }
      const json = JSON.parse(res.body) as CheckResult;
      onTick?.(json.state);
      if (json.state === 'SUCCESS') {
        return json;
      }
    }
    throw new LcError('等待判题结果超时。');
  }

  async interpret(
    slug: string,
    questionId: string,
    lang: string,
    code: string,
    dataInput: string,
    onTick?: (state: string) => void,
  ): Promise<CheckResult> {
    const referer = `${LC_BASE}/problems/${slug}/`;
    const r = await this.postJson<{ interpret_id: string }>(`/problems/${slug}/interpret_solution/`, referer, {
      lang,
      question_id: questionId,
      typed_code: code,
      data_input: dataInput,
    });
    return this.pollCheck(r.interpret_id, referer, onTick);
  }

  async submit(
    slug: string,
    questionId: string,
    lang: string,
    code: string,
    onTick?: (state: string) => void,
  ): Promise<CheckResult> {
    const referer = `${LC_BASE}/problems/${slug}/`;
    const r = await this.postJson<{ submission_id: number | string }>(`/problems/${slug}/submit/`, referer, {
      lang,
      question_id: questionId,
      typed_code: code,
    });
    const res = await this.pollCheck(String(r.submission_id), referer, onTick);
    res.submission_id = String(r.submission_id);
    return res;
  }
}
