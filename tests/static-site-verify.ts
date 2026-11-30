import assert from 'assert';
import childProcess from 'child_process';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function compareMirrors(relative = ''): void {
  for (const entry of fs.readdirSync(path.join(publicDir, relative), { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) compareMirrors(child);
    else {
      assert(fs.existsSync(path.join(root, 'docs', child)), `Static mirror is missing ${child}; run npm run sync:static`);
      assert(fs.readFileSync(path.join(publicDir, child)).equals(fs.readFileSync(path.join(root, 'docs', child))),
        `Static mirror differs from public/${child}; run npm run sync:static`);
    }
  }
}

function element() {
  return {
    hidden: false, value: '', textContent: '', disabled: false, style: {}, dataset: {}, handlers: {} as Record<string, Function>,
    classList: { toggle() {}, remove() {} },
    setAttribute() {}, removeAttribute() {}, focus() {}, select() {}, querySelector() { return null; },
    addEventListener(event: string, handler: Function) { this.handlers[event] = handler; },
  };
}

function loginFixture(pathname: string, responses: Record<string, () => Response>, initialStorage: Array<[string, string]> = []) {
  const elements = new Map<string, ReturnType<typeof element>>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id)!;
  };
  const tabs = ['signin', 'signup', 'admin'].map((mode) => Object.assign(element(), { dataset: { mode } }));
  const requests: Array<{ url: string; init: any }> = [];
  const timers: Function[] = [];
  const storage = new Map<string, string>(initialStorage);
  const location = new URL(`https://console.example${pathname}`);
  const navigations: string[] = [];
  Object.defineProperty(location, 'replace', { value: (url: string) => navigations.push(url) });
  const document = {
    documentElement: { dataset: {} }, hidden: false,
    getElementById(id: string) { return id === 'login-brand-plaque' ? null : get(id); },
    querySelectorAll(selector: string) { return selector === '.tab' ? tabs : []; },
    addEventListener() {},
  };
  const window = {
    location, document, matchMedia: () => ({ matches: false }),
    setTimeout(callback: Function) { timers.push(callback); return timers.length; },
    requestAnimationFrame() {},
  };
  const context = vm.createContext({
    window, document, location, URL, URLSearchParams, console,
    history: { replaceState() {} },
    localStorage: {
      getItem: (key: string) => storage.get(key) || null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    fetch: async (url: string, init: any) => {
      requests.push({ url, init });
      const responder = responses[url];
      assert(responder, `Unexpected login request: ${url}`);
      return responder();
    },
  });
  vm.runInContext(read('public/brand-logos.js'), context, { filename: 'public/brand-logos.js' });
  vm.runInContext(read('public/login.js'), context, { filename: 'public/login.js' });
  return { get, requests, timers, storage, navigations };
}

const htmlResponse = () => new Response('<!doctype html><title>Not found</title>', { status: 404, headers: { 'Content-Type': 'text/html' } });
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function run() {
  compareMirrors();
  assert.strictEqual(read('docs/.nojekyll'), '');
  const version = JSON.parse(read('public/version.json')).build;
  for (const file of ['index.html', 'login.html']) {
    const html = read(`public/${file}`);
    for (const match of html.matchAll(/(?:src|href)="\.\/[^"?]+\?v=([^"]+)"/g)) {
      assert.strictEqual(match[1], version, `${file} has a stale asset version`);
    }
    assert(!html.includes("setItem('vac_auth_token'"), `${file} must not persist browser session tokens`);
  }
  for (const file of ['app.js', 'login.js', 'opening.js', 'persona.js', 'brand-logos.js']) {
    childProcess.execFileSync(process.execPath, ['--check', path.join(publicDir, file)]);
    assert(!/saveAuthToken|vacReadAuthToken|Bearer \$\{tok\}/.test(read(`public/${file}`)), `${file} retains a legacy bearer handoff`);
  }
  const workflow = read('.github/workflows/jekyll-gh-pages.yml');
  assert(workflow.includes('path: ./public'), 'Pages must upload only the public browser assets');
  assert(!workflow.includes('source: ./\n'), 'Pages must not publish the repository root');
  assert(workflow.includes('assets/brand/mma-atelier-logo.png'), 'Pages smoke check must request the house crest');
  assert(workflow.includes('assets/brand/mma-atelier-icon.png'), 'Pages smoke check must request the house icon');
  assert(!workflow.includes('mma-gold-ember'), 'Pages must not depend on retired theme banners');
  const brandCss = read('public/brand-logos.css');
  assert(/\.mma-brand-icon\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/s.test(brandCss), 'Brand icon needs explicit dimensions');
  const brandJs = read('public/brand-logos.js').replace(/\/\*[\s\S]*?\*\//g, '');
  assert(!/sheen|logo-plate|exposure/i.test(brandJs), 'Transparent logo renderer must not restore plate/sheen overlays');
  assert(!/mma-wave|WAVE_BARS|mmaLiveWave/.test(brandJs), 'The house crest must not reintroduce synthetic equaliser bars');
  assert(!/requestAnimationFrame|setInterval/.test(brandJs), 'Brand renderer must not start a JS animation loop');
  assert(/mma-atelier-logo\.png/.test(brandJs) && /mma-atelier-icon\.png/.test(brandJs), 'Brand renderer must use the supplied crest and icon');
  assert(/THEME_LOGO_MAP/.test(brandJs), 'Theme lookup remains available to callers');
  for (const rel of ['assets/brand/mma-atelier-logo.png', 'assets/brand/mma-atelier-icon.png', 'assets/brand/mma-atelier-watermark.png']) {
    assert(fs.existsSync(path.join(publicDir, rel)), `Missing house brand asset ${rel}`);
    assert(fs.existsSync(path.join(root, 'docs', rel)), `Docs mirror is missing ${rel}`);
  }
  const atelier = read('public/atelier.css');
  assert(/:root\[data-theme="atelier"\]\s*\{/.test(atelier), 'House default tokens must be explicit');
  assert(/data-theme="cyan_signal"[\s\S]{0,500}data-theme="sakura"/.test(atelier), 'Legacy saved themes must resolve to house tokens');
  assert(/--bg:\s*#f3ede2/.test(atelier), 'House chalk ground is pinned');
  assert(/--ac:\s*#3f6448/.test(atelier), 'House moss accent is pinned at a readable contrast (about 5.6:1 on the paper ground)');
  assert(/body::after[\s\S]{0,500}mma-atelier-watermark\.png/.test(atelier), 'Every page gets the crest watermark');
  assert(/pointer-events:\s*none/.test(atelier), 'The watermark must not intercept input');
  assert(/prefers-reduced-motion: reduce/.test(atelier), 'House layer must honor reduced motion');
  assert(!/#00f2fe|#00F2FE|#7b2cbf|#7B2CBF/.test(atelier), 'House layer must not retain neon theme colours');
  assert(!/--ac-glow:\s*rgba/.test(atelier), 'Legacy glow token is disabled, not merely recoloured');
  for (const edition of ['terracotta', 'nocturne', 'botanic', 'chalk']) {
    assert(new RegExp(`\\[data-theme="${edition}"\\]`).test(atelier), `Missing house edition ${edition}`);
  }
  assert(/grid-template-columns:\s*repeat\(12/.test(atelier), 'Readiness ribbon must be the twelve-segment house meter');
  assert(/cmd-score-ribbon/.test(atelier), 'Circular readiness gauge is replaced by the ribbon');
  for (const oldTheme of ['mma-cyan-signal', 'mma-blue-ultraviolet', 'mma-cyan-field', 'mma-gold-ember', 'mma-ice-obsidian', 'mma-cyan-emerald', 'mma-cyan-aurora', 'mma-gold-crimson']) {
    assert(fs.existsSync(path.join(publicDir, 'assets', 'brand', `${oldTheme}.webp`)), `Retired banner archive must remain intact ${oldTheme}`);
    assert(fs.existsSync(path.join(root, 'brand-source', `${oldTheme}.jpg`)), `Missing brand source master ${oldTheme}`);
  }
  console.log('✓ Static mirrors, asset versions, JavaScript syntax, transparent brand assets and publication boundary');

  const staticLogin = loginFixture('/Voice-Agent-Console/login.html', {
    '/Voice-Agent-Console/api/auth/status': htmlResponse,
    '/Voice-Agent-Console/api/auth/signup': htmlResponse,
  });
  await flush();
  assert(staticLogin.get('auth-security-note').textContent.includes('Static demo only'), 'Static initialization must identify the browser-only demo');
  assert.strictEqual(staticLogin.get('signup-form').hidden, false, 'Static first visit must offer account creation');
  staticLogin.get('signup-name').value = 'Demo User';
  staticLogin.get('signup-email').value = 'demo@example.test';
  staticLogin.get('signup-password').value = 'Synthetic-Password-123';
  await staticLogin.get('signup-form').handlers.submit({ preventDefault() {} });
  await flush();
  assert.match(staticLogin.get('loader-text').textContent || '', /100% READY/, 'Sign-in loader reaches a ready state');
  staticLogin.timers.forEach((callback) => callback());
  assert.deepStrictEqual(staticLogin.navigations, ['/Voice-Agent-Console/'], 'Static signup must return to the project base path');
  assert(!staticLogin.storage.has('vac_auth_token'), 'Static signup must not create a server-session token');
  console.log('✓ GitHub Pages project-path login initialization and browser-local signup');

  // Regression: the console and login page must share the same browser-local
  // session key. A missing/undefined key made app.js discard a valid demo
  // session, redirect to login.html, and login.js immediately redirect back.
  const appSource = read('public/app.js');
  const loginSource = read('public/login.js');
  const loginHtml = read('public/login.html');
  // Regression: the mode switch looked like a disabled submit above the email
  // field. It now renders below the forms, and every submit follows its fields.
  const signinEmailAt = loginHtml.indexOf('id="signin-email"');
  const signinSubmitAt = loginHtml.indexOf('id="signin-submit"');
  const signupEmailAt = loginHtml.indexOf('id="signup-email"');
  const signupSubmitAt = loginHtml.indexOf('id="signup-submit"');
  const modeSwitchAt = loginHtml.indexOf('class="tabs"');
  assert(signinEmailAt > 0 && signinSubmitAt > signinEmailAt, 'Sign In submit must follow the email field');
  assert(signupEmailAt > 0 && signupSubmitAt > signupEmailAt, 'Sign Up submit must follow the email field');
  assert(modeSwitchAt > signinSubmitAt && modeSwitchAt > signupSubmitAt, 'Sign In / Create Account switch must render below the forms, never above the fields');
  assert(loginHtml.includes('id="auth-switch"') && loginHtml.includes('id="mode-note"'), 'The form switch must be a single labelled action below the form');
  assert(loginHtml.includes('>\n            Sign Up\n'), 'The sign-in form must offer a Sign Up action');
  const atelierCss = read('public/atelier.css');
  assert(/\.auth-shell \.tab\.active \{\s*display: none;\s*\}/.test(atelierCss), 'The active mode tab must be hidden so no duplicate Sign In button renders');
  const appSessionKey = appSource.match(/const VAC_CLOUD_SESSION_KEY = '([^']+)'/);
  const loginSessionKey = loginSource.match(/var CLOUD_SESSION_KEY = '([^']+)'/);
  assert(appSessionKey, 'app.js must define VAC_CLOUD_SESSION_KEY before reading the static demo session');
  assert(loginSessionKey, 'login.js must define CLOUD_SESSION_KEY');
  assert.strictEqual(appSessionKey![1], loginSessionKey![1], 'Static demo session keys must match');
  assert(appSource.indexOf('const VAC_CLOUD_SESSION_KEY') < appSource.indexOf('getItem(VAC_CLOUD_SESSION_KEY)'), 'Session key must be declared before use');
  assert(appSource.includes("fetch('./api/auth/status'") && appSource.includes("fetch('./api/state')"), 'Static-host probes must stay inside the GitHub Pages project path');

  const existingSession = JSON.stringify({ user: { id: 'usr_demo', fullName: 'Demo User', email: 'demo@example.test' }, signedInAt: new Date().toISOString() });
  const prefilledNext = '/Voice-Agent-Console/?tab=agents';
  const returningLogin = loginFixture('/Voice-Agent-Console/login.html?next=' + encodeURIComponent(prefilledNext), {
    '/Voice-Agent-Console/api/auth/status': htmlResponse,
  }, [[loginSessionKey![1], existingSession]]);
  await flush();
  assert.deepStrictEqual(returningLogin.navigations, [prefilledNext], 'A valid static session must return to the project path once, without double-prefixing next');
  console.log('✓ Static demo session key parity and redirect-loop regression');

  const serverLogin = loginFixture('/login', {
    '/api/auth/status': () => jsonResponse({ ok: true, authenticated: false, signupOpen: true, hasUsers: true, adminPasswordConfigured: false }),
    // A legacy or compromised response field must still never reach browser storage or URLs.
    '/api/auth/signup': () => jsonResponse({ ok: true, authenticated: true, token: 'must-not-be-stored', user: { fullName: 'Test User' } }, 201),
  });
  await flush();
  serverLogin.get('signup-name').value = 'Test User';
  serverLogin.get('signup-email').value = 'test@example.test';
  serverLogin.get('signup-password').value = 'Synthetic-Password-123';
  await serverLogin.get('signup-form').handlers.submit({ preventDefault() {} });
  await flush();
  serverLogin.timers.forEach((callback) => callback());
  assert.deepStrictEqual(serverLogin.navigations, ['/'], 'Cookie-only signup must navigate home');
  assert(!serverLogin.storage.has('vac_auth_token'), 'Signup must ignore a JSON session token');
  assert(serverLogin.requests.every((request) => request.init.credentials === 'same-origin' && !request.init.headers?.Authorization), 'Browser requests must use cookies, not bearer handoffs');
  console.log('✓ Cookie-only backend signup without token persistence or URL handoff');

  const storage = new Map([['vac_auth_token', 'legacy-secret']]);
  const location = new URL('https://console.example/?vac_token=legacy-secret&token=another-secret&tab=agents');
  const replacements: string[] = [];
  const browserStorage = {
    getItem: (key: string) => storage.get(key) || null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  };
  const history = { replaceState(_state: unknown, _title: string, url: string) { replacements.push(url); } };
  const window = { location, history, sessionStorage: browserStorage, localStorage: browserStorage };
  vm.runInNewContext(read('public/index.html').match(/<script>([\s\S]*?)<\/script>/)![1], {
    window, URLSearchParams, Date,
    sessionStorage: browserStorage, localStorage: browserStorage, history,
    fetch: () => Promise.resolve(jsonResponse({ build: version })),
  });
  await flush();
  assert(!storage.has('vac_auth_token'), 'Console boot must remove legacy stored tokens');
  assert.deepStrictEqual(replacements, ['/?tab=agents'], 'Console boot must strip URL credentials without losing navigation');
  console.log('✓ Legacy browser token cleanup');

  // Linux deployment surface: one generic installer (with the AWS entry point
  // kept as a wrapper), a compose file that persists state/secrets, and a
  // runbook. A syntax error here would only appear on the target host.
  const linuxDeploy = read('deploy/linux-deploy.sh');
  assert(linuxDeploy.includes('--host') && linuxDeploy.includes('dnf install') && linuxDeploy.includes('systemctl'), 'Linux installer must support systemd and dnf/RHEL-family hosts');
  assert(linuxDeploy.includes('deploy/linux-deploy.sh --host'), 'Installer usage must document the Linux --host entry point');
  assert(read('deploy/aws-deploy.sh').includes('deploy/linux-deploy.sh'), 'AWS entry point must delegate to the Linux installer');
  const compose = read('compose.yaml');
  assert(compose.includes('voice-agent-data:/data') && compose.includes('VAC_ENV_FILE: /data/.env'), 'Compose deployment must persist SQLite/recordings and managed secrets');
  assert(read('docs/LINUX-DEPLOYMENT.md').includes('deploy/linux-deploy.sh'), 'Linux runbook must document the installer');
  const dockerfile = read('Dockerfile');
  assert(dockerfile.includes('VAC_ENV_FILE=/data/.env') && dockerfile.includes('EXPOSE 8080'), 'Container must persist managed secrets and expose the unprivileged port');
  if (process.platform !== 'win32') {
    childProcess.execFileSync('bash', ['-n', path.join(root, 'deploy/linux-deploy.sh')]);
    childProcess.execFileSync('bash', ['-n', path.join(root, 'deploy/aws-deploy.sh')]);
  }
  console.log('✓ Linux deployment installer, compatibility wrapper, compose volume and secrets persistence');
  console.log('ALL STATIC SITE REGRESSION CHECKS PASSED');
}

run().catch((error) => { console.error('Static site verification FAILED:', error); process.exitCode = 1; });
