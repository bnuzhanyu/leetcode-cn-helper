import { QuestionDetail } from './api';

export type Lang = 'cpp' | 'python3';

export const LANG_EXT: Record<Lang, string> = { cpp: 'cpp', python3: 'py' };
export const LANG_LABEL: Record<Lang, string> = { cpp: 'C++', python3: 'Python3' };

interface Param {
  name: string;
  type: string;
}
interface Method {
  name: string;
  params: Param[];
  return?: { type: string };
}
interface Meta {
  name?: string;
  params?: Param[];
  return?: { type: string };
  output?: { paramindex?: number };
  classname?: string;
  constructor?: { params: Param[] };
  methods?: Method[];
  systemdesign?: boolean;
  manual?: boolean;
}

export interface GenOptions {
  rating?: number;
  contestTitle?: string;
}

// ---------------------------------------------------------------- 工具函数

export function htmlToText(html: string): string {
  return html
    .replace(/<sup>(.*?)<\/sup>/gi, '^$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|pre|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 从题面中提取每个示例的“输出”。 */
export function extractOutputs(q: QuestionDetail): string[] {
  const html = q.translatedContent || q.content || '';
  const lines = htmlToText(html).split('\n');
  const outs: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(?:输出|Output)\s*[:：]\s*(.*)$/i) ?? lines[i].match(/^\s*(?:输出|Output)\s*()$/i);
    if (!m) {
      continue;
    }
    let v = m[1].trim();
    if (!v) {
      // 值在下一行
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim()) {
          v = lines[j].trim();
          break;
        }
      }
    }
    outs.push(v);
  }
  return outs;
}

export function parseMeta(q: QuestionDetail): Meta | undefined {
  try {
    return q.metaData ? (JSON.parse(q.metaData) as Meta) : undefined;
  } catch {
    return undefined;
  }
}

function testLines(q: QuestionDetail): string[] {
  const raw = (q.exampleTestcases || q.sampleTestCase || '').replace(/\r/g, '');
  return raw.split('\n').filter((l, i, arr) => !(i === arr.length - 1 && l === ''));
}

const BASE_TYPES = new Set(['integer', 'long', 'double', 'float', 'boolean', 'string', 'character', 'ListNode', 'TreeNode', 'void']);

function unwrap(t: string): { base: string; depth: number } {
  let s = t.trim();
  let depth = 0;
  for (;;) {
    if (s.endsWith('[]')) {
      s = s.slice(0, -2);
      depth++;
    } else {
      const m = s.match(/^list<(.+)>$/i);
      if (!m) {
        break;
      }
      s = m[1].trim();
      depth++;
    }
  }
  if (/^string$/i.test(s)) {
    s = 'string';
  }
  return { base: s, depth };
}

function supported(t: string | undefined): boolean {
  if (!t) {
    return false;
  }
  return BASE_TYPES.has(unwrap(t).base);
}

function cppType(t: string): string {
  const { base, depth } = unwrap(t);
  const map: Record<string, string> = {
    integer: 'int',
    long: 'long long',
    double: 'double',
    float: 'double',
    boolean: 'bool',
    string: 'string',
    character: 'char',
    ListNode: 'ListNode*',
    TreeNode: 'TreeNode*',
    void: 'void',
  };
  let s = map[base] ?? base;
  for (let i = 0; i < depth; i++) {
    s = `vector<${s}>`;
  }
  return s;
}

function cppRaw(s: string): string {
  return `R"LC(${s})LC"`;
}

function pyStr(s: string): string {
  return JSON.stringify(s);
}

function safeIdent(name: string, lang: Lang): string {
  const cppKw = new Set(['new', 'delete', 'class', 'template', 'operator', 'this', 'auto', 'default', 'union', 'register', 'char', 'int', 'long', 'double', 'float', 'bool', 'string', 'vector']);
  const pyKw = new Set(['from', 'in', 'is', 'lambda', 'def', 'class', 'pass', 'global', 'not', 'and', 'or', 'list', 'str', 'int', 'type', 'id', 'max', 'min', 'sum', 'map', 'filter', 'len', 'input']);
  let n = name.replace(/[^A-Za-z0-9_]/g, '_');
  if ((lang === 'cpp' ? cppKw : pyKw).has(n)) {
    n += '_';
  }
  return n;
}

function snippetFor(q: QuestionDetail, lang: Lang): string | undefined {
  return q.codeSnippets?.find((s) => s.langSlug === lang)?.code;
}

/** Python 片段的空函数体补 pass，保证可直接运行。 */
function fillPythonPass(code: string): string {
  const lines = code.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = lines[i].match(/^(\s*)def\s.*:\s*$/);
    if (!m) {
      continue;
    }
    const indent = m[1].length;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) {
      j++;
    }
    const nextIndent = j < lines.length ? lines[j].match(/^(\s*)/)![1].length : -1;
    if (j >= lines.length || nextIndent <= indent) {
      out.push(' '.repeat(indent + 4) + 'pass');
    }
  }
  return out.join('\n').replace(/\s+$/, '') + '\n';
}

export function questionTitle(q: QuestionDetail): string {
  return q.translatedTitle || q.title;
}

function headerLines(q: QuestionDetail, lang: Lang, opts: GenOptions): string[] {
  const extra = [q.difficulty, opts.rating ? `难度分 ${Math.round(opts.rating)}` : '', opts.contestTitle ?? '']
    .filter(Boolean)
    .join(' | ');
  return [
    `@lc app=leetcode.cn id=${q.questionFrontendId} slug=${q.titleSlug} lang=${lang}`,
    `${q.questionFrontendId}. ${questionTitle(q)}  [${extra}]`,
    `https://leetcode.cn/problems/${q.titleSlug}/`,
  ];
}

// ---------------------------------------------------------------- 用例模型

interface FuncCase {
  args: string[];
  expected: string;
}
interface DesignCall {
  method: string;
  args: string[]; // 每个参数的 JSON 文本
}
interface DesignCase {
  calls: DesignCall[];
  expected: string;
}

function buildFuncCases(meta: Meta, q: QuestionDetail): FuncCase[] | undefined {
  const n = meta.params?.length ?? 0;
  if (n === 0) {
    return undefined;
  }
  const lines = testLines(q);
  if (lines.length < n || lines.length % n !== 0) {
    return undefined;
  }
  const outs = extractOutputs(q);
  const cases: FuncCase[] = [];
  for (let i = 0; i * n < lines.length; i++) {
    cases.push({ args: lines.slice(i * n, i * n + n), expected: outs[i] ?? '' });
  }
  return cases;
}

function buildDesignCases(meta: Meta, q: QuestionDetail): DesignCase[] | undefined {
  const lines = testLines(q);
  if (lines.length < 2 || lines.length % 2 !== 0) {
    return undefined;
  }
  const outs = extractOutputs(q);
  const cases: DesignCase[] = [];
  try {
    for (let i = 0; i * 2 < lines.length; i++) {
      const ops = JSON.parse(lines[i * 2]) as string[];
      const args = JSON.parse(lines[i * 2 + 1]) as unknown[][];
      if (ops.length !== args.length) {
        return undefined;
      }
      cases.push({
        calls: ops.map((op, k) => ({ method: op, args: (args[k] ?? []).map((a) => JSON.stringify(a)) })),
        expected: outs[i] ?? '',
      });
    }
  } catch {
    return undefined;
  }
  return cases;
}

function isFuncSupported(meta: Meta | undefined): meta is Meta {
  return (
    !!meta &&
    !meta.systemdesign &&
    !meta.manual &&
    !!meta.name &&
    !!meta.params &&
    meta.params.every((p) => supported(p.type)) &&
    supported(meta.return?.type ?? 'void')
  );
}

function isDesignSupported(meta: Meta | undefined): meta is Meta {
  return (
    !!meta &&
    !!meta.systemdesign &&
    !!meta.classname &&
    !!meta.methods &&
    (meta.constructor?.params ?? []).every((p) => supported(p.type)) &&
    meta.methods.every((m) => m.params.every((p) => supported(p.type)) && supported(m.return?.type ?? 'void'))
  );
}

// ---------------------------------------------------------------- C++

function genCppMain(q: QuestionDetail): string {
  const meta = parseMeta(q);
  const I = '    ';
  const body: string[] = [];

  if (isFuncSupported(meta)) {
    const cases = buildFuncCases(meta, q);
    if (cases) {
      const params = meta.params!;
      const retType = meta.return?.type ?? 'void';
      cases.forEach((c, idx) => {
        const name = `示例 ${idx + 1}`;
        body.push(`${I}// ${name}`, `${I}{`);
        params.forEach((p, k) => {
          body.push(`${I}${I}${cppType(p.type)} ${safeIdent(p.name, 'cpp')} = lc::parse<${cppType(p.type)}>(${cppRaw(c.args[k])});`);
        });
        const call = `Solution().${meta.name}(${params.map((p) => safeIdent(p.name, 'cpp')).join(', ')})`;
        if (retType === 'void') {
          const pi = Math.min(meta.output?.paramindex ?? 0, params.length - 1);
          body.push(`${I}${I}${call};`);
          body.push(`${I}${I}lc::check("${name}", ${safeIdent(params[pi].name, 'cpp')}, ${cppRaw(c.expected)});`);
        } else {
          body.push(`${I}${I}${cppType(retType)} result_ = ${call};`);
          body.push(`${I}${I}lc::check("${name}", result_, ${cppRaw(c.expected)});`);
        }
        body.push(`${I}}`);
      });
      return `int main() {\n${body.join('\n')}\n${I}return lc::summary();\n}\n`;
    }
  }

  if (isDesignSupported(meta)) {
    const cases = buildDesignCases(meta, q);
    if (cases) {
      const cls = meta.classname!;
      const methods = new Map(meta.methods!.map((m) => [m.name, m]));
      let ok = true;
      cases.forEach((c, idx) => {
        const name = `示例 ${idx + 1}`;
        body.push(`${I}// ${name}`, `${I}{`, `${I}${I}vector<string> out_;`, `${I}${I}${cls} *obj_ = nullptr;`);
        for (const call of c.calls) {
          const isCtor = call.method === cls;
          const sig: Param[] | undefined = isCtor ? meta.constructor?.params ?? [] : methods.get(call.method)?.params;
          if (!sig) {
            ok = false;
            break;
          }
          const decls = sig.map(
            (p, k) => `${cppType(p.type)} ${safeIdent(p.name, 'cpp')} = lc::parse<${cppType(p.type)}>(${cppRaw(call.args[k] ?? 'null')});`,
          );
          const argList = sig.map((p) => safeIdent(p.name, 'cpp')).join(', ');
          let stmt: string;
          if (isCtor) {
            stmt = `delete obj_; obj_ = new ${cls}(${argList}); out_.push_back("null");`;
          } else {
            const rt = methods.get(call.method)!.return?.type ?? 'void';
            stmt =
              rt === 'void'
                ? `obj_->${call.method}(${argList}); out_.push_back("null");`
                : `out_.push_back(lc::toString(obj_->${call.method}(${argList})));`;
          }
          body.push(`${I}${I}{ ${[...decls, stmt].join(' ')} }`);
        }
        body.push(`${I}${I}lc::report("${name}", lc::join(out_), ${cppRaw(c.expected)});`, `${I}${I}delete obj_;`, `${I}}`);
      });
      if (ok) {
        return `int main() {\n${body.join('\n')}\n${I}return lc::summary();\n}\n`;
      }
    }
  }

  // 不支持自动生成的题型：保留样例作为注释
  const lines = testLines(q);
  return [
    'int main() {',
    `${I}// TODO: 该题的参数类型或题型暂不支持自动生成测试，请手动编写。样例输入：`,
    ...lines.map((l) => `${I}//   ${l}`),
    ...extractOutputs(q).map((o, i) => `${I}// 示例 ${i + 1} 输出: ${o}`),
    `${I}return 0;`,
    '}',
    '',
  ].join('\n');
}

/** C++ 片段开头被 /* *\/ 注释掉的自定义 Node 等类定义（ListNode/TreeNode 除外）需要取消注释才能编译。 */
function uncommentCppDefs(code: string): string {
  return code.replace(/^\/\*(?!\*)\s*\n([\s\S]*?)\n\s*\*\/\s*\n/, (all, inner: string) =>
    /\b(class|struct)\s+(?!ListNode\b|TreeNode\b)\w+/.test(inner) ? inner + '\n\n' : all,
  );
}

function genCpp(q: QuestionDetail, opts: GenOptions): string {
  const snippet = snippetFor(q, 'cpp');
  if (!snippet) {
    throw new Error('该题没有 C++ 代码模板。');
  }
  return [
    ...headerLines(q, 'cpp', opts).map((l) => `// ${l}`),
    '#include "lc_helper.h"',
    '',
    '// @lc code=start',
    uncommentCppDefs(snippet.replace(/\r/g, '')).replace(/\s+$/, ''),
    '// @lc code=end',
    '',
    genCppMain(q),
  ].join('\n');
}

// ---------------------------------------------------------------- Python

function genPyMain(q: QuestionDetail): string {
  const meta = parseMeta(q);
  const I = '    ';
  const body: string[] = [];

  if (isFuncSupported(meta)) {
    const cases = buildFuncCases(meta, q);
    if (cases) {
      const params = meta.params!;
      const retType = meta.return?.type ?? 'void';
      cases.forEach((c, idx) => {
        const name = `示例 ${idx + 1}`;
        body.push(`${I}# ${name}`);
        params.forEach((p, k) => {
          body.push(`${I}${safeIdent(p.name, 'python3')} = parse(${pyStr(c.args[k])}, ${pyStr(p.type)})`);
        });
        const call = `Solution().${meta.name}(${params.map((p) => safeIdent(p.name, 'python3')).join(', ')})`;
        if (retType === 'void') {
          const pi = Math.min(meta.output?.paramindex ?? 0, params.length - 1);
          body.push(`${I}${call}`);
          body.push(
            `${I}check(${pyStr(name)}, ${safeIdent(params[pi].name, 'python3')}, ${pyStr(c.expected)}, ${pyStr(params[pi].type)})`,
          );
        } else {
          body.push(`${I}check(${pyStr(name)}, ${call}, ${pyStr(c.expected)}, ${pyStr(retType)})`);
        }
        body.push('');
      });
      return `if __name__ == "__main__":\n${body.join('\n')}${I}summary()\n`;
    }
  }

  if (isDesignSupported(meta)) {
    const cases = buildDesignCases(meta, q);
    if (cases) {
      const cls = meta.classname!;
      const methods = new Map(meta.methods!.map((m) => [m.name, m]));
      let ok = true;
      cases.forEach((c, idx) => {
        const name = `示例 ${idx + 1}`;
        body.push(`${I}# ${name}`, `${I}out_ = []`, `${I}obj_ = None`);
        for (const call of c.calls) {
          const isCtor = call.method === cls;
          const sig: Param[] | undefined = isCtor ? meta.constructor?.params ?? [] : methods.get(call.method)?.params;
          if (!sig) {
            ok = false;
            break;
          }
          const args = sig.map((p, k) => `parse(${pyStr(call.args[k] ?? 'null')}, ${pyStr(p.type)})`).join(', ');
          if (isCtor) {
            body.push(`${I}obj_ = ${cls}(${args})`, `${I}out_.append(None)`);
          } else {
            const rt = methods.get(call.method)!.return?.type ?? 'void';
            body.push(
              rt === 'void'
                ? `${I}obj_.${call.method}(${args}); out_.append(None)`
                : `${I}out_.append(obj_.${call.method}(${args}))`,
            );
          }
        }
        body.push(`${I}report(${pyStr(name)}, to_str(out_), ${pyStr(c.expected)})`, '');
      });
      if (ok) {
        return `if __name__ == "__main__":\n${body.join('\n')}${I}summary()\n`;
      }
    }
  }

  return [
    'if __name__ == "__main__":',
    `${I}# TODO: 该题的参数类型或题型暂不支持自动生成测试，请手动编写。样例输入：`,
    ...testLines(q).map((l) => `${I}#   ${l}`),
    ...extractOutputs(q).map((o, i) => `${I}# 示例 ${i + 1} 输出: ${o}`),
    `${I}pass`,
    '',
  ].join('\n');
}

function genPython(q: QuestionDetail, opts: GenOptions): string {
  const snippet = snippetFor(q, 'python3');
  if (!snippet) {
    throw new Error('该题没有 Python3 代码模板。');
  }
  return [
    ...headerLines(q, 'python3', opts).map((l) => `# ${l}`),
    'from lc_helper import *',
    '',
    '# @lc code=start',
    fillPythonPass(snippet).replace(/\s+$/, ''),
    '# @lc code=end',
    '',
    '',
    genPyMain(q),
  ].join('\n');
}

export function generate(q: QuestionDetail, lang: Lang, opts: GenOptions = {}): string {
  return lang === 'cpp' ? genCpp(q, opts) : genPython(q, opts);
}

// ---------------------------------------------------------------- 文件解析（运行/提交时使用）

export interface LcFileInfo {
  id: string;
  slug: string;
  lang: Lang;
}

export function parseLcHeader(text: string): LcFileInfo | undefined {
  const m = text.match(/@lc app=leetcode\.cn id=(\S+) slug=(\S+) lang=(cpp|python3)/);
  return m ? { id: m[1], slug: m[2], lang: m[3] as Lang } : undefined;
}

export function extractSolution(text: string): string {
  const m = text.match(/@lc code=start[^\n]*\n([\s\S]*?)\n[^\n]*@lc code=end/);
  return m ? m[1] : text;
}

export function exampleInput(q: QuestionDetail): string {
  return testLines(q).join('\n');
}
