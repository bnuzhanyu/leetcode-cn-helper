import * as vscode from 'vscode';
import * as http from 'http';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as cp from 'child_process';
import WebSocket from 'ws';
import { Credential, LeetCodeClient, UserStatus, LC_BASE } from './api';

const SECRET_KEY = 'lcHelper.credential';
const USER_KEY = 'lcHelper.user';
export const BRIDGE_PORT = 27895;

function randomCsrf(): string {
  return crypto.randomBytes(24).toString('hex');
}

function findChromiumBrowser(): string | undefined {
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Arc.app/Contents/MacOS/Arc',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      path.join(process.env.HOME ?? '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    );
  } else if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']].filter(
      Boolean,
    ) as string[];
    for (const r of roots) {
      candidates.push(
        path.join(r, 'Google/Chrome/Application/chrome.exe'),
        path.join(r, 'Microsoft/Edge/Application/msedge.exe'),
        path.join(r, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
      );
    }
  } else {
    for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']) {
      for (const dir of (process.env.PATH ?? '').split(':')) {
        candidates.push(path.join(dir, bin));
      }
    }
  }
  return candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
}

interface CdpCookie {
  name: string;
  value: string;
  domain: string;
}

/**
 * 零粘贴网页弹窗登录：启动受控浏览器窗口打开 leetcode.cn 登录页，
 * 每次启动自动清理弹窗内旧 Cookie（防止误锁死在登错的小号上），登录完成后自动提取凭据并关闭窗口。
 */
async function popupWebLogin(
  storageDir: string,
  client: LeetCodeClient,
  token: vscode.CancellationToken,
  report: (msg: string) => void,
): Promise<{ cred: Credential; user: UserStatus } | undefined> {
  const browser = findChromiumBrowser();
  if (!browser) {
    throw new Error('未检测到 Chrome / Edge / Brave 浏览器，请改用默认浏览器桥接扩展。');
  }
  const profileDir = path.join(storageDir, 'login-window-profile');
  // 每次登录前清空旧会话目录，避免之前登错号后无法切换账号
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  fs.mkdirSync(profileDir, { recursive: true });
  const portFile = path.join(profileDir, 'DevToolsActivePort');

  const proc = cp.spawn(
    browser,
    [
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      `--app=${LC_BASE}/accounts/login/?next=%2Fproblemset%2F`,
    ],
    { detached: false, stdio: 'ignore' },
  );
  let exited = false;
  proc.on('exit', () => (exited = true));
  proc.on('error', () => (exited = true));

  const deadline = Date.now() + 10 * 60 * 1000;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  let wsUrl: string | undefined;
  while (!wsUrl) {
    if (token.isCancellationRequested || exited || Date.now() > deadline) {
      if (!exited) {
        proc.kill();
      }
      return undefined;
    }
    try {
      const [port, p] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      if (port && p) {
        wsUrl = `ws://127.0.0.1:${port.trim()}${p.trim()}`;
      }
    } catch {
      /* wait */
    }
    await wait(250);
  }

  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  let seq = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)!(msg.result ?? msg.error);
        pending.delete(msg.id);
      }
    } catch {
      /* ignore */
    }
  });
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve(undefined);
        }
      }, 5000);
    });

  report('请在弹出的登录小窗中登录你的目标账号（如密码 / 微信 / GitHub）…');
  let lastTried = '';
  try {
    while (!token.isCancellationRequested && !exited && Date.now() < deadline) {
      const res = await send('Storage.getCookies');
      const cookies: CdpCookie[] = res?.cookies ?? [];
      const lc = cookies.filter((c) => c.domain.endsWith('leetcode.cn'));
      const session = lc.find((c) => c.name === 'LEETCODE_SESSION')?.value;
      const csrf = lc.find((c) => c.name === 'csrftoken')?.value;
      if (session && session !== lastTried) {
        lastTried = session;
        const cred = { session, csrf: csrf || randomCsrf() };
        try {
          const user = await client.userStatus(cred);
          if (user.isSignedIn) {
            await send('Browser.close');
            return { cred, user };
          }
        } catch {
          lastTried = '';
        }
      }
      await wait(1200);
    }
  } finally {
    ws.close();
    if (!exited) {
      setTimeout(() => !exited && proc.kill(), 1200);
    }
  }
  return undefined;
}

export function parseCredentialInput(raw: string): Credential | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      let session: string | undefined;
      let csrf: string | undefined;
      for (const item of arr) {
        if (item?.name === 'LEETCODE_SESSION' && typeof item.value === 'string') {
          session = item.value.trim();
        } else if (item?.name === 'csrftoken' && typeof item.value === 'string') {
          csrf = item.value.trim();
        } else if (typeof item?.LEETCODE_SESSION === 'string') {
          session = item.LEETCODE_SESSION.trim();
          if (typeof item?.csrftoken === 'string') {
            csrf = item.csrftoken.trim();
          }
        }
      }
      if (session) {
        return { session, csrf: csrf || randomCsrf() };
      }
    } catch {
      /* continue */
    }
  }
  const normalized = trimmed
    .replace(/\^"/g, '"')
    .replace(/\^\r?\n/g, ' ')
    .replace(/\\\r?\n/g, ' ');
  const matchKV = (name: string): string | undefined => {
    const re = new RegExp(`(?:^|[;\\s'"\`&])${name}\\s*=\\s*([^;\\s'"\`&\\\\]+)`, 'i');
    return normalized.match(re)?.[1]?.trim();
  };
  let session = matchKV('LEETCODE_SESSION');
  let csrf = matchKV('csrftoken');
  if (!session) {
    const tabSession = trimmed.match(/(?:^|\n)\s*LEETCODE_SESSION\t([^\t\r\n]+)/);
    const tabCsrf = trimmed.match(/(?:^|\n)\s*csrftoken\t([^\t\r\n]+)/);
    if (tabSession?.[1]) {
      session = tabSession[1].trim();
      csrf = tabCsrf?.[1]?.trim();
    }
  }
  if (!session && /^[A-Za-z0-9._\-]{32,}$/.test(trimmed)) {
    session = trimmed;
  }
  return session ? { session, csrf: csrf || randomCsrf() } : undefined;
}

export function formatUserDisplay(u: UserStatus): string {
  const slug = u.userSlug || u.username;
  const name = u.realName && u.realName !== slug ? `${u.realName} (@${slug})` : `@${slug}`;
  const ac = u.acStats ? ` · 已通过 ${u.acStats.total} 题` : '';
  return `${name}${ac}`;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class AuthManager {
  private _onDidChange = new vscode.EventEmitter<UserStatus | undefined>();
  readonly onDidChange = this._onDidChange.event;
  user: UserStatus | undefined;
  private loginPanel: vscode.WebviewPanel | undefined;
  private bridgeServer: http.Server | undefined;

  constructor(private ctx: vscode.ExtensionContext, private client: LeetCodeClient) {}

  async init() {
    const legacyDir = path.join(this.ctx.globalStorageUri.fsPath, 'browser-profile');
    if (fs.existsSync(legacyDir)) {
      fs.rm(legacyDir, { recursive: true, force: true }, () => undefined);
    }
    // 常驻启动本地桥接端口（仅监听 127.0.0.1），随时支持用户在默认浏览器点一下桥接扩展图标即刻同步/切号！
    this.startBridgeServer(async (cred) => {
      const ok = await this.verifyAndSave(cred, this.loginPanel);
      if (ok) {
        vscode.commands.executeCommand('lcHelper.syncStatus');
      }
    });

    const raw = await this.ctx.secrets.get(SECRET_KEY);
    if (raw) {
      try {
        const cred = JSON.parse(raw) as Credential;
        this.client.setCredential(cred);
        this.user = this.ctx.globalState.get<UserStatus>(USER_KEY);
        this.fire();
        this.client
          .userStatus()
          .then(async (u) => {
            if (!u.isSignedIn) {
              vscode.window.showWarningMessage('leetcode.cn 登录已过期，请重新登录。', '登录').then((a) => {
                if (a) {
                  vscode.commands.executeCommand('lcHelper.login');
                }
              });
              await this.clear();
            } else {
              this.user = u;
              await this.ctx.globalState.update(USER_KEY, u);
              this.fire();
            }
          })
          .catch(() => undefined);
      } catch {
        await this.clear();
      }
    } else {
      this.fire();
    }
  }

  private fire() {
    vscode.commands.executeCommand('setContext', 'lcHelper.signedIn', !!this.user?.isSignedIn);
    this._onDidChange.fire(this.user);
  }

  async save(cred: Credential, user: UserStatus) {
    await this.ctx.secrets.store(SECRET_KEY, JSON.stringify(cred));
    await this.ctx.globalState.update(USER_KEY, user);
    this.client.setCredential(cred);
    this.user = user;
    this.fire();
  }

  async clear() {
    await this.ctx.secrets.delete(SECRET_KEY);
    await this.ctx.globalState.update(USER_KEY, undefined);
    this.client.setCredential(undefined);
    this.user = undefined;
    this.fire();
  }

  async openLoginPanel(_autoOpenBrowser = false): Promise<boolean> {
    if (this.loginPanel) {
      this.loginPanel.reveal(vscode.ViewColumn.Active);
      return false;
    }

    return new Promise<boolean>((resolve) => {
      let resolved = false;
      const finish = (ok: boolean) => {
        if (!resolved) {
          resolved = true;
          resolve(ok);
        }
      };

      const panel = vscode.window.createWebviewPanel(
        'lcHelper.login',
        '登录 leetcode.cn',
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true },
      );
      this.loginPanel = panel;

      const bridgeDir = path.join(this.ctx.extensionPath, 'browser-bridge');
      panel.webview.html = this.renderLoginHtml(bridgeDir);

      panel.webview.onDidReceiveMessage(async (msg: { cmd: string; raw?: string }) => {
        switch (msg.cmd) {
          case 'popupLogin': {
            panel.webview.postMessage({ type: 'busy', message: '已打开网页登录小窗，请在窗口中登录你的账号（无需复制粘贴）…' });
            try {
              const res = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: 'LeetCode CN 网页登录', cancellable: true },
                (p, token) => popupWebLogin(this.ctx.globalStorageUri.fsPath, this.client, token, (m) => p.report({ message: m })),
              );
              if (res) {
                await this.save(res.cred, res.user);
                const summary = formatUserDisplay(res.user);
                panel.webview.postMessage({
                  type: 'success',
                  user: {
                    display: summary,
                    slug: res.user.userSlug || res.user.username,
                    acStats: res.user.acStats,
                  },
                });
                vscode.window.showInformationMessage(`leetcode.cn 登录成功：${summary}`);
                finish(true);
              } else {
                panel.webview.postMessage({ type: 'error', message: '登录窗口已关闭或已取消。' });
              }
            } catch (e) {
              panel.webview.postMessage({ type: 'error', message: (e as Error).message });
            }
            break;
          }
          case 'openBrowser':
            vscode.env.openExternal(vscode.Uri.parse(`${LC_BASE}/problemset/`));
            break;
          case 'copyBridgePath':
            await vscode.env.clipboard.writeText(bridgeDir);
            vscode.window.showInformationMessage(`已复制桥接扩展路径：${bridgeDir}`);
            break;
          case 'revealBridge':
            if (fs.existsSync(bridgeDir)) {
              vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(bridgeDir));
            }
            break;
          case 'fromClipboard': {
            const clip = await vscode.env.clipboard.readText();
            if (!clip.trim()) {
              panel.webview.postMessage({ type: 'error', message: '剪贴板为空。' });
              return;
            }
            if (await this.tryRawLogin(clip, panel)) {
              finish(true);
            }
            break;
          }
          case 'submitRaw': {
            if (await this.tryRawLogin(msg.raw ?? '', panel)) {
              finish(true);
            }
            break;
          }
        }
      });

      panel.onDidDispose(() => {
        this.loginPanel = undefined;
        finish(false);
      });
    });
  }

  private async tryRawLogin(raw: string, panel?: vscode.WebviewPanel): Promise<boolean> {
    const cred = parseCredentialInput(raw);
    if (!cred) {
      const msg = '未识别到 LEETCODE_SESSION。';
      panel ? panel.webview.postMessage({ type: 'error', message: msg }) : vscode.window.showErrorMessage(msg);
      return false;
    }
    return this.verifyAndSave(cred, panel);
  }

  private async verifyAndSave(cred: Credential, panel?: vscode.WebviewPanel): Promise<boolean> {
    panel?.webview.postMessage({ type: 'busy', message: '正在向 leetcode.cn 校验账号并读取刷题进度…' });
    try {
      const user = await this.client.userStatus(cred);
      if (!user.isSignedIn) {
        const msg = '登录凭据无效或已过期。';
        panel ? panel.webview.postMessage({ type: 'error', message: msg }) : vscode.window.showErrorMessage(msg);
        return false;
      }
      await this.save(cred, user);
      const summary = formatUserDisplay(user);
      if (panel) {
        panel.webview.postMessage({
          type: 'success',
          user: { display: summary, slug: user.userSlug || user.username, acStats: user.acStats },
        });
      }
      vscode.window.showInformationMessage(`leetcode.cn 登录成功：${summary}`);
      return true;
    } catch (e) {
      const msg = `校验登录失败：${(e as Error).message}`;
      panel ? panel.webview.postMessage({ type: 'error', message: msg }) : vscode.window.showErrorMessage(msg);
      return false;
    }
  }

  async loginWithCookie(): Promise<boolean> {
    return this.openLoginPanel(false);
  }

  private startBridgeServer(onCred: (cred: Credential) => Promise<void>) {
    if (this.bridgeServer) {
      return;
    }
    const srv = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/auth') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session?: string; csrf?: string };
            if (!body.session) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'missing session' }));
              return;
            }
            await onCred({ session: body.session, csrf: body.csrf || randomCsrf() });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    srv.on('error', () => undefined);
    srv.listen(BRIDGE_PORT, '127.0.0.1');
    this.bridgeServer = srv;
  }

  private renderLoginHtml(bridgeDir: string): string {
    const nonce = crypto.randomBytes(12).toString('hex');
    const cur = this.user?.isSignedIn ? formatUserDisplay(this.user) : '';
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); max-width: 720px; margin: 0 auto; padding: 24px 20px 48px; line-height: 1.65; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  .sub { color: var(--vscode-descriptionForeground); margin-bottom: 18px; font-size: 13px; }
  .card { background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 8px; padding: 16px 18px; margin-bottom: 16px; }
  .title { font-weight: 600; font-size: 14.5px; margin-bottom: 6px; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 8px 15px; border-radius: 4px; cursor: pointer; font-size: 13px; font-weight: 500; }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button:hover { opacity: 0.92; }
  textarea { width: 100%; box-sizing: border-box; min-height: 70px; margin-top: 8px; padding: 8px 10px; border-radius: 4px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); font-family: var(--vscode-editor-font-family); font-size: 12px; }
  code { background: var(--vscode-textCodeBlock-background); padding: 1px 5px; border-radius: 3px; font-family: var(--vscode-editor-font-family); font-size: 12px; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
  .status { margin-bottom: 16px; padding: 10px 14px; border-radius: 6px; display: none; font-size: 13px; }
  .status.error { display: block; background: rgba(245, 34, 45, 0.14); border: 1px solid rgba(245, 34, 45, 0.45); }
  .status.ok { display: block; background: rgba(82, 196, 26, 0.15); border: 1px solid rgba(82, 196, 26, 0.5); }
  .status.busy { display: block; background: var(--vscode-textCodeBlock-background); }
  details { margin-top: 8px; font-size: 12.5px; color: var(--vscode-descriptionForeground); }
  summary { cursor: pointer; color: var(--vscode-textLink-foreground); font-weight: 500; }
  ol { margin: 6px 0; padding-left: 20px; }
</style>
</head>
<body>
  <h1>登录 leetcode.cn</h1>
  <div class="sub">
    ${cur ? `当前已绑定账号：<strong>${esc(cur)}</strong>（若账号不对，可直接用下方任一方式重新登录覆盖）` : '任选以下一种「零粘贴」方式完成登录授权：'}
  </div>

  <div id="statusBox" class="status"></div>

  <div class="card">
    <div class="title">🚀 方式一：弹出网页小窗直接登录（零复制粘贴，开箱即用）</div>
    <div>弹出独立的力扣登录小窗，你在网页上正常登录（账号密码 / 微信 / GitHub 等），登录完<strong>自动提取会话并同步 AC 状态</strong>，无需开 F12 或复制任何内容。<br>
    <small style="color:var(--vscode-descriptionForeground)">提示：每次点击都会开启干净会话；登录后会在上方显示你的 <code>@userSlug</code> 与通过题数，若不小心扫错了号再点一次即可换号。</small></div>
    <div class="row">
      <button id="btnPopup">🚀 打开登录小窗直接登录</button>
    </div>
  </div>

  <div class="card">
    <div class="title">🧩 方式二：直接同步「默认浏览器」现成账号（装一次桥接扩展，永久一键零粘贴）</div>
    <div>由于力扣未开放第三方 OAuth 回调，外部程序无法越权直接读取你默认浏览器的加密 Cookie；只需加载一次内置的轻量桥接扩展，即可一键把默认浏览器已登录的 <code>unruffled-hugleefq</code> 同步过来：</div>
    <ol>
      <li>在默认浏览器地址栏输入 <code>chrome://extensions</code>（或 <code>edge://extensions</code>），开启右上角「开发者模式」。</li>
      <li>点「加载已解压的扩展程序」，选择下方目录（加载后在默认浏览器点一下扩展图标即显示绿色 <code>OK</code> 完成同步，全程无需打开此页面！）：<br><code>${esc(bridgeDir)}</code></li>
    </ol>
    <div class="row">
      <button id="btnBridge">📂 在访达中定位扩展目录</button>
      <button class="secondary" id="btnCopyPath">复制目录路径</button>
      <button class="secondary" id="btnOpen">🌐 打开 leetcode.cn</button>
    </div>
  </div>

  <details>
    <summary>备用方式：从剪贴板导入（Copy as cURL / LEETCODE_SESSION）</summary>
    <div class="card" style="margin-top:8px;">
      <div class="row" style="margin-top:0;">
        <button class="secondary" id="btnClip">📋 读取剪贴板并登录</button>
      </div>
      <textarea id="rawInput" placeholder="或在此粘贴 Copy as cURL / Cookie / LEETCODE_SESSION…"></textarea>
      <div class="row">
        <button class="secondary" id="btnManual">验证并登录</button>
      </div>
    </div>
  </details>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const box = document.getElementById('statusBox');
  function show(cls, text) {
    box.className = 'status ' + cls;
    box.textContent = text;
  }
  document.getElementById('btnPopup').onclick = () => vscode.postMessage({ cmd: 'popupLogin' });
  document.getElementById('btnOpen').onclick = () => vscode.postMessage({ cmd: 'openBrowser' });
  document.getElementById('btnBridge').onclick = () => vscode.postMessage({ cmd: 'revealBridge' });
  document.getElementById('btnCopyPath').onclick = () => vscode.postMessage({ cmd: 'copyBridgePath' });
  document.getElementById('btnClip').onclick = () => vscode.postMessage({ cmd: 'fromClipboard' });
  document.getElementById('btnManual').onclick = () => vscode.postMessage({ cmd: 'submitRaw', raw: document.getElementById('rawInput').value });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'busy') show('busy', '⏳ ' + m.message);
    else if (m.type === 'error') show('error', '❌ ' + m.message);
    else if (m.type === 'success') {
      const s = m.user.acStats ? '（简单 ' + m.user.acStats.easy + ' / 中等 ' + m.user.acStats.medium + ' / 困难 ' + m.user.acStats.hard + '）' : '';
      show('ok', '✅ 已登录：' + m.user.display + ' ' + s + '！若此账号不是你要用的号，再点一次「打开登录小窗」即可重登换号。');
    }
  });
</script>
</body>
</html>`;
  }
}
