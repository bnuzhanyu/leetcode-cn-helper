import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { CheckResult, LeetCodeClient, LcError } from './api';
import { exampleInput, extractSolution, LcFileInfo, parseLcHeader } from './codegen';
import { ProblemStore } from './problemStore';

function q(s: string): string {
  return process.platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`;
}

async function activeLcFile(): Promise<{ doc: vscode.TextDocument; info: LcFileInfo } | undefined> {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc) {
    vscode.window.showWarningMessage('请先打开由插件生成的题目代码文件。');
    return undefined;
  }
  const info = parseLcHeader(doc.getText());
  if (!info) {
    vscode.window.showWarningMessage('当前文件缺少 “@lc app=leetcode.cn …” 头部注释，无法识别题目。');
    return undefined;
  }
  if (doc.isDirty) {
    await doc.save();
  }
  return { doc, info };
}

let terminal: vscode.Terminal | undefined;
function getTerminal(cwd: string): vscode.Terminal {
  if (!terminal || terminal.exitStatus !== undefined) {
    terminal = vscode.window.createTerminal({ name: 'LeetCode CN', cwd });
  }
  return terminal;
}
vscode.window.onDidCloseTerminal((t) => {
  if (t === terminal) {
    terminal = undefined;
  }
});

export async function runLocal() {
  const f = await activeLcFile();
  if (!f) {
    return;
  }
  const cfg = vscode.workspace.getConfiguration('lcHelper');
  const file = f.doc.uri.fsPath;
  const dir = path.dirname(file);
  let cmd: string;
  if (f.info.lang === 'cpp') {
    const binDir = path.join(os.tmpdir(), 'lc-helper');
    fs.mkdirSync(binDir, { recursive: true });
    const bin = path.join(binDir, `lc_${f.info.id.replace(/\W/g, '_')}${process.platform === 'win32' ? '.exe' : ''}`);
    cmd = `cd ${q(dir)} && ${cfg.get('cppCompiler', 'g++')} ${cfg.get('cppFlags', '-std=c++17 -O2 -Wall')} -I ${q(dir)} ${q(file)} -o ${q(bin)} && ${q(bin)}`;
  } else {
    cmd = `cd ${q(dir)} && ${cfg.get('pythonPath', 'python3')} ${q(file)}`;
  }
  const t = getTerminal(dir);
  t.show(true);
  t.sendText(cmd, true);
}

const output = vscode.window.createOutputChannel('LeetCode CN');

function line(s = '') {
  output.appendLine(s);
}

function showCheck(kind: 'test' | 'submit', r: CheckResult, input: string) {
  output.clear();
  output.show(true);
  const title = kind === 'test' ? '远程测试结果' : '提交结果';
  line(`======== ${title} ========`);
  if (r.compile_error || r.status_msg === 'Compile Error') {
    line('❌ 编译错误');
    line(r.full_compile_error || r.compile_error || '');
    return;
  }
  if (r.run_success === false && kind === 'test') {
    line(`❌ ${r.status_msg}`);
    line(r.full_runtime_error || r.runtime_error || '');
    if (r.last_testcase) {
      line(`\n最后执行的输入:\n${r.last_testcase}`);
    }
    return;
  }
  if (kind === 'test') {
    const answers = r.code_answer ?? [];
    const expected = r.expected_code_answer ?? [];
    const stdout = r.std_output_list ?? [];
    const inputs = input.split('\n');
    const per = answers.length ? Math.max(1, Math.round(inputs.length / answers.length)) : inputs.length;
    let allOk = true;
    answers.forEach((ans, i) => {
      if (i >= expected.length && ans === '') {
        return;
      }
      const exp = expected[i];
      const ok = exp === undefined || ans === exp;
      allOk &&= ok;
      line(`${ok ? '✅' : '❌'} 用例 ${i + 1}`);
      line(`  输入:   ${inputs.slice(i * per, i * per + per).join(' | ')}`);
      line(`  输出:   ${ans}`);
      if (exp !== undefined) {
        line(`  预期:   ${exp}`);
      }
      if (stdout[i]) {
        line(`  标准输出:\n${stdout[i].replace(/^/gm, '    ')}`);
      }
    });
    line();
    line(`${r.correct_answer ?? allOk ? '✅ 全部用例通过' : '❌ 存在未通过用例'}   ${r.status_runtime ?? ''}  ${r.status_memory ?? ''}`);
    return;
  }
  // submit
  const accepted = r.status_msg === 'Accepted';
  line(`${accepted ? '✅' : '❌'} ${translateStatus(r.status_msg)}   通过用例 ${r.total_correct ?? '?'} / ${r.total_testcases ?? '?'}`);
  if (accepted) {
    line(
      `执行用时: ${r.status_runtime}${r.runtime_percentile != null ? `（击败 ${r.runtime_percentile.toFixed(2)}%）` : ''}`,
    );
    line(`内存消耗: ${r.status_memory}${r.memory_percentile != null ? `（击败 ${r.memory_percentile.toFixed(2)}%）` : ''}`);
  } else {
    if (r.full_runtime_error || r.runtime_error) {
      line(r.full_runtime_error || r.runtime_error || '');
    }
    if (r.last_testcase) {
      line(`\n最后执行的输入:\n${r.last_testcase}`);
    }
    if (r.code_output) {
      line(`\n输出:\n${Array.isArray(r.code_output) ? r.code_output.join('\n') : r.code_output}`);
    }
    if (r.expected_output) {
      line(`\n预期:\n${r.expected_output}`);
    }
    if (r.std_output) {
      line(`\n标准输出:\n${r.std_output}`);
    }
  }
  if (r.submission_id) {
    line(`\n提交详情: https://leetcode.cn/submissions/detail/${r.submission_id}/`);
  }
}

function translateStatus(s?: string): string {
  const m: Record<string, string> = {
    Accepted: '通过',
    'Wrong Answer': '解答错误',
    'Time Limit Exceeded': '超出时间限制',
    'Memory Limit Exceeded': '超出内存限制',
    'Runtime Error': '执行出错',
    'Output Limit Exceeded': '超出输出限制',
    'Compile Error': '编译出错',
  };
  return s ? (m[s] ? `${m[s]}（${s}）` : s) : '未知';
}

async function ensureLogin(client: LeetCodeClient): Promise<boolean> {
  if (client.signedIn) {
    return true;
  }
  const pick = await vscode.window.showWarningMessage('该操作需要登录 leetcode.cn。', '使用默认浏览器登录');
  if (pick) {
    await vscode.commands.executeCommand('lcHelper.login');
  }
  return client.signedIn;
}

function handleError(e: unknown) {
  const err = e as LcError;
  if (err.status === 401 || err.status === 403) {
    vscode.window.showErrorMessage(err.message, '重新登录').then((a) => a && vscode.commands.executeCommand('lcHelper.login'));
  } else {
    vscode.window.showErrorMessage(`LeetCode CN：${err.message}`);
  }
}

export async function testRemote(client: LeetCodeClient) {
  const f = await activeLcFile();
  if (!f || !(await ensureLogin(client))) {
    return;
  }
  try {
    const qd = await client.question(f.info.slug);
    const defaultInput = exampleInput(qd);
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(beaker) 使用题目示例用例', value: 'example' },
        { label: '$(edit) 自定义输入（在示例基础上编辑）', value: 'custom' },
      ],
      { title: '远程测试' },
    );
    if (!pick) {
      return;
    }
    let input = defaultInput;
    if (pick.value === 'custom') {
      const v = await vscode.window.showInputBox({
        title: '自定义测试输入（每行一个参数，用 \\n 分隔多行）',
        value: defaultInput.replace(/\n/g, '\\n'),
        ignoreFocusOut: true,
      });
      if (v === undefined) {
        return;
      }
      input = v.replace(/\\n/g, '\n');
    }
    const code = extractSolution(f.doc.getText());
    const r = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `远程测试 ${f.info.id}…` },
      (p) => client.interpret(f.info.slug, qd.questionId, f.info.lang, code, input, (s) => p.report({ message: s })),
    );
    showCheck('test', r, input);
  } catch (e) {
    handleError(e);
  }
}

export async function submit(client: LeetCodeClient, store: ProblemStore) {
  const f = await activeLcFile();
  if (!f || !(await ensureLogin(client))) {
    return;
  }
  try {
    const qd = await client.question(f.info.slug);
    const code = extractSolution(f.doc.getText());
    const r = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `提交 ${f.info.id}…` },
      (p) => client.submit(f.info.slug, qd.questionId, f.info.lang, code, (s) => p.report({ message: s })),
    );
    showCheck('submit', r, '');
    if (r.status_msg === 'Accepted') {
      await store.markSolved(qd.questionFrontendId);
      vscode.window.showInformationMessage(`🎉 ${qd.questionFrontendId}. ${qd.translatedTitle || qd.title} 通过！`);
    } else {
      vscode.window.showWarningMessage(`提交结果：${translateStatus(r.status_msg)}`);
    }
  } catch (e) {
    handleError(e);
  }
}
