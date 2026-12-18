import * as vscode from 'vscode';
import { LeetCodeClient, QuestionDetail } from './api';
import { ProblemStore, ratingColor } from './problemStore';
import { ProblemRef } from './views';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const DIFF: Record<string, [string, string]> = {
  Easy: ['简单', '#00af9b'],
  Medium: ['中等', '#ffb800'],
  Hard: ['困难', '#ff2d55'],
};

export class PreviewPanel {
  private panel: vscode.WebviewPanel | undefined;
  private current: ProblemRef | undefined;
  private currentDetail: QuestionDetail | undefined;

  constructor(private client: LeetCodeClient, private store: ProblemStore) {
    store.onDidChange(() => {
      if (this.panel && this.currentDetail) {
        this.panel.webview.html = this.html(this.currentDetail);
      }
    });
  }

  async show(ref: ProblemRef) {
    this.current = ref;
    this.currentDetail = undefined;
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel('lcHelper.preview', ref.title, vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: false,
      });
      this.panel.onDidDispose(() => {
        this.panel = undefined;
        this.currentDetail = undefined;
      });
      this.panel.webview.onDidReceiveMessage((m: { cmd: string; lang?: string }) => {
        if (!this.current) {
          return;
        }
        switch (m.cmd) {
          case 'gen':
            vscode.commands.executeCommand('lcHelper.generateCode', this.current, m.lang);
            break;
          case 'favorite':
            vscode.commands.executeCommand('lcHelper.toggleFavorite', this.current);
            break;
          case 'open':
            vscode.env.openExternal(vscode.Uri.parse(`https://leetcode.cn/problems/${this.current.slug}/`));
            break;
          case 'solution': {
            const p = this.store.bySlug(this.current.slug);
            const sol = this.store.solution(p?.solutionId);
            const url = sol
              ? `https://leetcode.cn/problems/${this.current.slug}/solutions/${sol.id}/${sol.titleSlug}/`
              : `https://leetcode.cn/problems/${this.current.slug}/solutions/`;
            vscode.env.openExternal(vscode.Uri.parse(url));
            break;
          }
        }
      });
    } else {
      this.panel.reveal(undefined, false);
    }
    this.panel.title = `${ref.id}. ${ref.title}`;
    this.panel.webview.html = this.loadingHtml(ref);
    try {
      const q = await this.client.question(ref.slug);
      if (this.current === ref && this.panel) {
        this.currentDetail = q;
        this.panel.title = `${q.questionFrontendId}. ${q.translatedTitle || q.title}`;
        this.panel.webview.html = this.html(q);
      }
    } catch (e) {
      if (this.panel) {
        this.panel.webview.html = this.wrap(`<h2>加载失败</h2><p>${esc((e as Error).message)}</p>`);
      }
    }
  }

  private wrap(body: string): string {
    const nonce = Math.random().toString(36).slice(2);
    return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body { font-family: var(--vscode-font-family); font-size: 14px; line-height: 1.7; padding: 0 20px 40px; color: var(--vscode-foreground); }
h1 { font-size: 20px; margin-bottom: 6px; }
.meta { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
.badge { padding: 1px 8px; border-radius: 10px; font-size: 12px; color: #fff; }
.tag { padding: 1px 8px; border-radius: 10px; font-size: 12px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.toolbar { position: sticky; top: 0; background: var(--vscode-editor-background); padding: 10px 0; display: flex; gap: 8px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 12px; z-index: 1; }
button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 5px 12px; border-radius: 3px; cursor: pointer; }
button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button:hover { opacity: .9; }
pre { background: var(--vscode-textCodeBlock-background); padding: 10px; border-radius: 4px; white-space: pre-wrap; }
code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 0 3px; border-radius: 3px; }
pre code { background: none; padding: 0; }
img { max-width: 100%; }
.example-block { background: var(--vscode-textCodeBlock-background); padding: 8px 12px; border-radius: 4px; }
</style></head><body>${body}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
document.querySelectorAll('[data-cmd]').forEach(b => b.addEventListener('click', () => vscode.postMessage({ cmd: b.dataset.cmd, lang: b.dataset.lang })));
</script></body></html>`;
  }

  private loadingHtml(ref: ProblemRef): string {
    return this.wrap(`<h1>${esc(ref.id)}. ${esc(ref.title)}</h1><p>加载中…</p>`);
  }

  private html(q: QuestionDetail): string {
    const rated = this.store.bySlug(q.titleSlug);
    const [dn, dc] = DIFF[q.difficulty] ?? [q.difficulty, '#888'];
    const solved = this.store.isSolved(q.questionFrontendId, q.titleSlug);
    const fav = this.store.isFavorite(q.questionFrontendId, q.titleSlug);
    const contest = rated ? this.store.contest(rated.contestId) : undefined;
    const tags = (q.topicTags ?? []).map((t) => `<span class="tag">${esc(t.translatedName || t.name)}</span>`).join('');
    const content = q.translatedContent || q.content || '<p><i>题面不可用（可能是会员题，需要登录 PLUS 账号）。</i></p>';
    return this.wrap(`
<div class="toolbar">
  <button data-cmd="gen" data-lang="cpp">生成 C++ 代码</button>
  <button data-cmd="gen" data-lang="python3">生成 Python 代码</button>
  <button class="secondary" data-cmd="favorite">${fav ? '★ 已收藏' : '☆ 收藏'}</button>
  <button class="secondary" data-cmd="open">在浏览器打开</button>
  <button class="secondary" data-cmd="solution">${rated?.solutionId ? '灵神题解' : '题解'}</button>
</div>
<h1>${esc(q.questionFrontendId)}. ${esc(q.translatedTitle || q.title)}</h1>
<div class="meta">
  <span class="badge" style="background:${dc}">${dn}</span>
  ${rated ? `<span class="badge" style="background:${ratingColor(rated.rating)}">难度分 ${Math.round(rated.rating)}</span>` : ''}
  ${solved ? '<span class="badge" style="background:#52c41a">✓ 已通过</span>' : ''}
  ${contest ? `<span class="tag">${esc(contest.title)}</span>` : ''}
  ${q.isPaidOnly ? '<span class="tag">🔒 会员题</span>' : ''}
  ${tags}
</div>
${content}`);
  }
}
