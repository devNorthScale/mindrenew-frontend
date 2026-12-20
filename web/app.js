// Tela do MindRenew. O servidor é a fonte de verdade: aqui nada de pontos ou datas é calculado, só exibido.

const app = document.querySelector('#app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => Number(n || 0).toLocaleString('en-US');

const svg = (d) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const icon = {
  home: svg('<path d="M4 10.5 12 4l8 6.5V20H4z"/><path d="M9.5 20v-6h5v6"/>'),
  chart: svg('<path d="M6 20v-7M12 20V5M18 20v-10"/>'),
  box: svg('<rect x="3.5" y="8" width="17" height="12" rx="1.5"/><path d="M3.5 12h17M12 8v12M8 8V5h8v3"/>'),
  user: svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.200 1.900 7 5.5"/>'),
  right: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  left: svg('<path d="M15 5l-7 7 7 7"/>'),
  next: svg('<path d="M9 5l7 7-7 7"/>'),
  star: svg('<path d="M12 3.5l2.600 5.400 5.900.800-4.300 4.100 1 5.900L12 16.900 6.800 19.700l1-5.900L3.500 9.700l5.900-.800z"/>'),
  check: svg('<path d="M5 12.500l4.500 4.500L19 7.500"/>'),
  lock: svg('<rect x="5" y="10.500" width="14" height="10" rx="2"/><path d="M8.500 10.500V7.500a3.500 3.500 0 0 1 7 0v3"/>'),
  mail: svg('<rect x="3.500" y="5.500" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>'),
  sliders: svg('<path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h8M16 17h4"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="14" cy="17" r="2"/>'),
  help: svg('<circle cx="12" cy="12" r="8.500"/><path d="M9.700 9.500a2.400 2.400 0 1 1 3.300 2.300c-.700.300-1 .800-1 1.700M12 16.600v.100"/>'),
  out: svg('<path d="M10 5H5.500v14H10M15 8l4 4-4 4M19 12H9.500"/>'),
  book: svg('<path d="M12 6.500C10.500 5.300 8 5 4.500 5v13c3.500 0 6 .300 7.500 1.500 1.500-1.200 4-1.500 7.500-1.500V5c-3.500 0-6 .300-7.500 1.500zM12 6.500V19.500"/>'),
  download: svg('<path d="M12 4v11M7.500 11l4.500 4.500L16.500 11M5 19.500h14"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>'),
  camera: svg('<path d="M4 8.500h3l1.500-2.500h7L17 8.500h3v10.500H4z"/><circle cx="12" cy="13.500" r="3.200"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
};

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** `image` (um Blob) vai como o corpo da requisição; o resto vai em JSON. */
async function api(path, { method = 'GET', body, image } = {}) {
  const write = method !== 'GET';
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: write ? { 'Content-Type': image ? image.type : 'application/json', 'x-app': '1' } : {},
      body: write ? (image ?? JSON.stringify(body ?? {})) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError("We couldn't reach the server. Check your connection and try again.", 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new ApiError(data?.error || 'Something went wrong. Please try again.', res.status);
  return data;
}

/**
 * Reduz a foto no próprio aparelho antes de enviar: fica leve e perde os dados embutidos pela câmera (como o local).
 * `square` recorta o centro, para a foto de perfil.
 */
async function shrinkImage(file, max, square = false) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let sx = 0;
    let sy = 0;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (square) {
      const side = Math.min(sw, sh);
      sx = (sw - side) / 2;
      sy = (sh - side) / 2;
      sw = sh = side;
    }
    const scale = Math.min(1, max / Math.max(sw, sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.82));
    if (!blob) throw new Error('sem imagem');
    return blob;
  } catch {
    throw new ApiError('We couldn’t read that photo. Try a JPG or PNG image.', 400);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const PHOTO_SIDE = 1280; // lado maior das fotos do registro, em pixels
const AVATAR_SIDE = 512;

let S = null; // estado devolvido por /api/state
let lastCheckin = null; // resposta do registro de hoje, para a tela de conclusão
let supportEmail = ''; // público, para o link de suporte da tela de acesso

const fmtDay = (date) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const fmtLongDay = (date) => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const fmtDate = (isoText) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(new Date(isoText));
const fmtDateTime = (isoText) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(isoText));

function applyPreferences() {
  const root = document.documentElement;
  root.dataset.text = S?.account.textSize || 'normal';
  root.classList.toggle('contrast', !!S?.account.highContrast);
}

async function refresh() {
  S = await api('state');
  applyPreferences();
  if (S.account?.email) track('identify', S.account.email);
}

/** Sessão encerrada ou assinatura sem acesso mudam a tela inteira; devolve true quando já tratou o erro. */
function handled(err) {
  if (err.status === 401) {
    S = null;
    applyPreferences();
    loginScreen('Your session has ended. Please sign in again.');
    return true;
  }
  if (err.status === 402) {
    refresh().then(guard, () => loginScreen());
    return true;
  }
  return false;
}

/** Roda uma ação de botão: bloqueia o segundo clique e mostra a falha sem perder o que a pessoa preencheu. */
async function act(button, busyText, statusEl, fn) {
  const label = button.innerHTML;
  button.disabled = true;
  button.textContent = busyText;
  if (statusEl) statusEl.textContent = '';
  try {
    await fn();
  } catch (err) {
    if (handled(err)) return;
    if (statusEl) statusEl.textContent = err.message;
  } finally {
    // Se a ação trocou de tela, o botão já saiu da página; se ficou na mesma tela, volta ao normal.
    if (button.isConnected && button.disabled && button.textContent === busyText) {
      button.disabled = false;
      button.innerHTML = label;
    }
  }
}

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

// ---------- Moldura ----------

const NAV = [
  ['home', 'Home', icon.home],
  ['progress', 'Progress', icon.chart],
  ['services', 'Services', icon.box],
  ['profile', 'Profile', icon.user],
];

const navLinks = (active) =>
  NAV.map(([key, label, ic]) => `<a class="nav-item${key === active ? ' active' : ''}" href="#/${key}"${key === active ? ' aria-current="page"' : ''}>${ic}<span>${label}</span></a>`).join('');

const logo = '<img class="logo" src="img/logo.png" alt="MindRenew" width="900" height="292">';
const brand = `<a class="brand" href="#/home">${logo}</a>`;

const avatarMark = () =>
  S.account.avatar
    ? `<img class="avatar" src="${esc(S.account.avatar)}" alt="">`
    : `<span class="avatar" aria-hidden="true">${esc((S.account.name || S.account.email)[0].toUpperCase())}</span>`;

function shell(active, content, back) {
  const backLink = back ? `<a class="back" href="${back[0]}">${icon.left}<span>${esc(back[1])}</span></a>` : `<span class="top-brand">${brand}</span>`;
  app.innerHTML = `
    <div class="shell">
      <aside class="side">
        ${brand}
        <nav aria-label="Main">${navLinks(active)}</nav>
        <p class="side-user">${esc(S.account.name || S.account.email)}</p>
      </aside>
      <div class="main">
        <header class="top">${backLink}<a class="chip" href="#/progress" aria-label="${num(S.points.totalPoints)} total points">${num(S.points.totalPoints)} pts</a></header>
        <main class="content" id="content">${content}</main>
      </div>
      <nav class="tabs" aria-label="Main">${navLinks(active)}</nav>
    </div>`;
  window.scrollTo(0, 0);
}

const $ = (selector) => app.querySelector(selector);
// Medição de uso do painel do time de info produto (t.js): só a tela aberta, os toques e a rolagem; nunca o que a pessoa digita.
// Se o medidor não carregou (bloqueador, painel fora do ar), a chamada não faz nada.
const track = (fn, arg) => { try { (window.itq = window.itq || []).push([fn, arg]); } catch {} };
const primary = (label, attrs = '', ic = icon.right) => `<button class="btn" type="button" ${attrs}><span>${label}</span>${ic}</button>`;
const secondary = (label, attrs = '', ic = icon.right) => `<button class="btn secondary" type="button" ${attrs}><span>${label}</span>${ic}</button>`;
const primaryLink = (label, href, ic = icon.right) => `<a class="btn" href="${href}"><span>${label}</span>${ic}</a>`;

// ---------- Acesso ----------

function loginScreen(message = '') {
  track('view', 'login');
  app.innerHTML = `
    <main class="auth">
      <img class="auth-photo" src="img/hero.jpg" alt="A jar of natural honey with ground cinnamon and pink salt on a light countertop">
      <section class="auth-card">
        <p class="brand big">${logo}</p>
        <h1>Take back control of your mind, one day at a time.</h1>
        <p class="tagline">All in one place.</p>
        <p class="lead">Sign in with the email from your purchase.</p>
        <form id="login" novalidate>
          <label for="email">Purchase email</label>
          <div class="field-icon">${icon.mail}<input id="email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" maxlength="254" required></div>
          <p class="status" id="status" role="status" aria-live="polite">${esc(message)}</p>
          <button class="btn" type="submit"><span>Access my account</span>${icon.right}</button>
          <p class="agree">By continuing, you agree to our <a href="/terms">Terms of Use</a> and <a href="/privacy">Privacy Policy</a>.</p>
        </form>
        <p class="help">Need help with access?<br><a id="support" href="#">Contact support</a></p>
      </section>
    </main>`;
  const status = $('#status');
  if (supportEmail) $('#support').href = `mailto:${supportEmail}`;
  else $('#support').closest('.help').hidden = true;
  $('#login').addEventListener('submit', (event) => {
    event.preventDefault();
    const email = $('#email').value.trim();
    if (!email) {
      status.textContent = 'Enter the email from your purchase.';
      return;
    }
    act(event.target.querySelector('button'), 'Checking access…', status, async () => {
      await api('login', { method: 'POST', body: { email, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
      await refresh();
      location.hash = '#/home';
      guard();
    });
  });
}

function noAccessScreen() {
  track('view', 'no-access');
  const sub = S.subscription;
  const text =
    sub.status === 'canceled'
      ? 'Your paid period has ended. Your history is saved and will be here if you come back.'
      : "We couldn't confirm an active subscription for this account. Your history is saved and will be here when your access is restored.";
  app.innerHTML = `
    <main class="auth plain">
      <section class="auth-card">
        <p class="brand big">${logo}</p>
        <h1>Your subscription isn’t active.</h1>
        <p class="lead">${text}</p>
        <p class="muted">Signed in as ${esc(S.account.email)}</p>
        <a class="btn" href="mailto:${esc(S.supportEmail)}"><span>Contact support</span>${icon.mail}</a>
        <a class="btn secondary" href="/api/export" download><span>Download my data</span>${icon.download}</a>
        <button class="text-btn" type="button" id="signout">${icon.out}<span>Sign out</span></button>
        <p class="status" id="status" role="status" aria-live="polite"></p>
        <p class="agree"><a href="/terms">Terms of Use</a> · <a href="/privacy">Privacy Policy</a></p>
      </section>
    </main>`;
  $('#signout').addEventListener('click', (event) => signOut(event.currentTarget, $('#status')));
}

function signOut(button, status) {
  act(button, 'Signing out…', status, async () => {
    await api('logout', { method: 'POST' });
    S = null;
    applyPreferences();
    location.hash = '';
    loginScreen();
  });
}

// ---------- Questionário (primeiro acesso e edição do perfil) ----------

const NEURO = [
  ['alzheimers', 'Alzheimer’s disease'],
  ['vascular_dementia', 'Vascular dementia'],
  ['lewy_body_dementia', 'Lewy body dementia'],
  ['frontotemporal_dementia', 'Frontotemporal dementia'],
  ['mixed_dementia', 'Mixed dementia'],
  ['mci', 'Mild cognitive impairment (MCI)'],
  ['amnesia', 'Amnesia'],
  ['other', 'Other'],
];

function profileFields(p) {
  const option = (value, label, current) => `<option value="${value}"${value === (current ?? '') ? ' selected' : ''}>${label}</option>`;
  const chosen = p.neuroConditions ?? [];
  const check = ([value, label]) =>
    `<label class="choice"><input type="checkbox" name="neuroConditions" value="${value}"${chosen.includes(value) ? ' checked' : ''}><span>${label}</span></label>`;
  const answered = chosen.length > 0;
  return `
    <label for="name">What should we call you?</label>
    <div class="field-icon">${icon.user}<input id="name" name="name" type="text" autocomplete="given-name" maxlength="60" placeholder="Your name" value="${esc(p.name)}"></div>

    <div class="field-row">
      <div>
        <label for="age">Age</label>
        <input id="age" name="age" type="number" inputmode="numeric" min="18" max="120" placeholder="Years" value="${esc(p.age)}">
      </div>
      <div>
        <label for="gender">Gender</label>
        <select id="gender" name="gender">
          ${option('', 'Select', p.gender)}${option('female', 'Female', p.gender)}${option('male', 'Male', p.gender)}${option('nonbinary', 'Non-binary', p.gender)}${option('undisclosed', 'Prefer not to say', p.gender)}
        </select>
      </div>
    </div>

    <label for="weight">Weight</label>
    <div class="field-row unit">
      <input id="weight" name="weight" type="number" inputmode="decimal" min="20" max="900" step="0.1" placeholder="Weight" value="${esc(p.weight)}">
      <select name="weightUnit" aria-label="Weight unit">${option('lb', 'lb', p.weightUnit || 'lb')}${option('kg', 'kg', p.weightUnit || 'lb')}</select>
    </div>

    <fieldset>
      <legend>Do you have any of these neurological conditions?</legend>
      <p class="hint">Optional. Select all that apply. Your answer is stored privately with your profile, and you can change or remove it at any time.</p>
      ${NEURO.map(check).join('')}
      <div id="neuro-detail"${chosen.includes('other') ? '' : ' hidden'}>
        <label for="neuroDetail">Which one? <span class="optional">(optional)</span></label>
        <input id="neuroDetail" name="neuroDetail" type="text" maxlength="200" value="${esc(p.neuroDetail)}">
      </div>
      <label class="choice consent" id="neuro-consent"${answered ? '' : ' hidden'}>
        <input type="checkbox" name="neuroConsent"${answered ? ' checked' : ''}>
        <span>I agree that MindRenew may store this health-related answer in my profile, as described in the <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span>
      </label>
    </fieldset>`;
}

const neuroChosen = (form) => [...form.querySelectorAll('input[name="neuroConditions"]:checked')].map((input) => input.value);

function wireProfileFields(form) {
  form.addEventListener('change', (event) => {
    if (event.target.name !== 'neuroConditions') return;
    const chosen = neuroChosen(form);
    $('#neuro-detail').hidden = !chosen.includes('other');
    $('#neuro-consent').hidden = chosen.length === 0;
  });
}

function readProfile(form) {
  const f = form.elements;
  return {
    name: f.name.value,
    age: f.age.value,
    gender: f.gender.value,
    weight: f.weight.value,
    weightUnit: f.weightUnit.value,
    neuroConditions: neuroChosen(form),
    neuroDetail: f.neuroDetail.value,
    neuroConsent: f.neuroConsent.checked,
  };
}

function onboardingScreen() {
  track('view', 'onboarding');
  app.innerHTML = `
    <main class="auth plain">
      <section class="auth-card wide">
        <p class="pill">First visit</p>
        <h1>Let’s make this<br>feel like you.</h1>
        <p class="lead">A few details to personalize your daily routine. Every field is optional.</p>
        <form id="onboarding" novalidate>
          ${profileFields(S.profile)}
          <div class="note-card">${icon.sliders}<div><strong>Comfortable reading</strong><p>You can change text size and contrast in your profile.</p></div></div>
          <p class="status" id="status" role="status" aria-live="polite"></p>
          <button class="btn" type="submit"><span>Continue to my routine</span>${icon.right}</button>
          <button class="text-btn center" type="button" id="skip">Skip for now</button>
        </form>
      </section>
    </main>`;
  window.scrollTo(0, 0);
  const form = $('#onboarding');
  const status = $('#status');
  wireProfileFields(form);
  const finish = async (body) => {
    await api('onboarding', { method: 'POST', body });
    await refresh();
    location.hash = '#/home';
    guard();
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    act(form.querySelector('button[type=submit]'), 'Saving…', status, () => finish(readProfile(form)));
  });
  $('#skip').addEventListener('click', (event) => act(event.currentTarget, 'One moment…', status, () => finish({ skip: true })));
}

// ---------- Home ----------
// O centro da Home é o registro de hoje; a receita fica logo abaixo, para consulta.

function homeScreen() {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const { totalPoints, daysRecorded } = S.points;
  const today = S.today.recorded
    ? `<p class="recorded">${icon.check}<span>Recorded today. Come back tomorrow for your next record.</span></p>
       <a class="text-btn" href="#/day/${S.today.date}">View today’s record</a>`
    : `<p>Already taken it today?<br>Record it and earn 100 points.</p>
       ${primaryLink('Record today', '#/checkin', icon.check)}`;
  shell(
    'home',
    `<h1>${greeting}${S.account.name ? `, ${esc(S.account.name)}` : ''}</h1>
     <p class="lead">A little time for your daily routine.</p>
     <section class="card today-card">
       <p class="pill">Today</p>
       <h2>Your daily honey</h2>
       <p class="dose">${esc(S.recipe.dose)}</p>
       ${today}
     </section>
     <article class="card recipe-card">
       <div class="photo"><img src="${esc(S.recipe.homeImage)}" alt="A jar of natural honey with ground cinnamon and pink salt"></div>
       <div class="card-body">
         <h2>Your Honey Recipe</h2>
         <p>Prepare once. Follow your routine daily.</p>
         <a class="text-btn" href="#/recipe">View recipe</a>
       </div>
     </article>
     <p class="totals">${num(totalPoints)} ${totalPoints === 1 ? 'point' : 'points'} · ${num(daysRecorded)} ${daysRecorded === 1 ? 'day' : 'days'} recorded</p>`,
  );
}

// ---------- Receita e preparo ----------

function recipeScreen() {
  const r = S.recipe;
  const state = S.prep.state;
  const action =
    state === 'in_progress'
      ? primaryLink('Continue preparation', '#/prep')
      : primary(state === 'completed' ? 'Prepare a new batch' : 'Start preparation', 'id="start"');
  const extra =
    state === 'completed'
      ? `<p class="muted">Last batch prepared on ${fmtDate(S.prep.completedAt)}. Preparing a new batch keeps your points and history.</p><a class="text-btn center" href="#/steps">Review the steps</a>`
      : '';
  shell(
    'home',
    `<div class="photo wide strip"><img src="${esc(r.image)}" alt="Honey, ground cinnamon and pink salt in small white bowls"></div>
     <p class="pill">Prepare &amp; repeat</p>
     <h1>Your daily honey recipe</h1>
     <p class="batch">${icon.clock}<span>${esc(r.batchNote)}</span></p>
     <div class="row-head"><h2>Ingredients</h2><span class="muted">Approx. measures</span></div>
     <ul class="ingredients">
       ${r.ingredients.map((i) => `<li><img src="${esc(i.image)}" alt=""><div><strong>${esc(i.name)}</strong><span>${esc(i.measure)}</span></div></li>`).join('')}
     </ul>
     <p class="hint">${esc(r.note)}</p>
     <p class="status" id="status" role="status" aria-live="polite"></p>
     ${action}${extra}`,
    ['#/home', 'Honey Recipe'],
  );
  $('#start')?.addEventListener('click', (event) =>
    act(event.currentTarget, 'One moment…', $('#status'), async () => {
      clearTimer();
      S.prep = await api('prep/start', { method: 'POST' });
      go('#/prep');
    }),
  );
}

function stepView(index, actions) {
  const steps = S.recipe.steps;
  const step = steps[index - 1];
  return `
    <p class="step-count">Step ${index} of ${steps.length}</p>
    <h1>${esc(step.title)}</h1>
    <div class="segments" role="img" aria-label="Step ${index} of ${steps.length}">${steps.map((_, i) => `<span class="${i < index ? 'on' : ''}"></span>`).join('')}</div>
    <div class="photo wide tall"><img src="${esc(step.image)}" alt=""></div>
    <p class="measure">${icon.book}<span>${esc(step.measure)}</span></p>
    <h2>${esc(step.heading)}</h2>
    <p class="lead">${esc(step.text)}</p>
    <p class="status" id="status" role="status" aria-live="polite"></p>
    ${actions}`;
}

function prepScreen() {
  if (S.prep.state !== 'in_progress') return go('#/recipe');
  const step = S.prep.step;
  const info = S.recipe.steps[step - 1];
  const last = step === S.recipe.steps.length;
  const waits = !last && info.timerMinutes > 0;
  const prev = step > 1 ? '<button class="text-btn center" type="button" id="prev">Previous step</button>' : '';
  shell(
    'home',
    stepView(
      step,
      waits
        ? `<div id="timer-zone" data-minutes="${Number(info.timerMinutes)}"></div>${prev}`
        : `${primary(last ? 'Mark preparation complete' : 'Next step', 'id="next"', last ? icon.check : icon.right)}${prev}`,
    ),
    ['#/recipe', 'Preparation'],
  );
  const status = $('#status');
  const move = (to) => async () => {
    S.prep = await api('prep/step', { method: 'POST', body: { step: to } });
    clearTimer(); // o timer vale para uma passagem pela etapa de espera
    prepScreen();
  };
  if (waits) {
    mountTimer($('#timer-zone'), (button) => act(button, 'Saving…', status, move(step + 1)));
  } else {
    $('#next').addEventListener('click', (event) =>
      act(
        event.currentTarget,
        'Saving…',
        status,
        last
          ? async () => {
              S.prep = await api('prep/complete', { method: 'POST' });
              go('#/prep-done');
            }
          : move(step + 1),
      ),
    );
  }
  $('#prev')?.addEventListener('click', (event) => act(event.currentTarget, 'One moment…', status, move(step - 1)));
}

/** Consulta ao guia depois de um preparo concluído. Não grava nada. */
function stepsScreen(index = 1) {
  track('view', `steps/${index}`);
  const total = S.recipe.steps.length;
  shell(
    'home',
    stepView(
      index,
      `${index < total ? primary('Next step', 'id="next"') : primaryLink('Back to the recipe', '#/recipe')}
       ${index > 1 ? '<button class="text-btn center" type="button" id="prev">Previous step</button>' : ''}`,
    ),
    ['#/recipe', 'Preparation'],
  );
  $('#next')?.addEventListener('click', () => stepsScreen(index + 1));
  $('#prev')?.addEventListener('click', () => stepsScreen(index - 1));
}

function prepDoneScreen() {
  if (S.prep.state !== 'completed') return go('#/recipe');
  shell(
    'home',
    `<div class="done-mark">${icon.check}</div>
     <h1>Your batch is ready.</h1>
     <p class="lead">Preparation saved on ${fmtDate(S.prep.completedAt)}. ${esc(S.recipe.batchNote)}</p>
     <p class="muted">Preparing a batch doesn’t record your day.</p>
     ${S.today.recorded ? '' : primaryLink('Record today', '#/checkin', icon.check)}
     <a class="btn ${S.today.recorded ? '' : 'secondary'}" href="#/home"><span>Back to Home</span>${icon.home}</a>`,
  );
}

// ---------- Timer da etapa de espera ----------
// O horário de término fica guardado no aparelho: sair da tela ou recarregar a página não zera a contagem.
// O alarme toca com o app aberto; por isso a tela é mantida acesa enquanto o timer corre, onde o navegador permite.

const TIMER_KEY = 'mr_timer_end';
const TIMER_STALE_MS = 6 * 3600 * 1000;
const saved = {
  read() {
    try {
      return Number(localStorage.getItem(TIMER_KEY)) || 0;
    } catch {
      return 0;
    }
  },
  write(value) {
    try {
      if (value) localStorage.setItem(TIMER_KEY, String(value));
      else localStorage.removeItem(TIMER_KEY);
    } catch {}
  },
};

const timer = { endAt: 0, rang: false, alarm: 0, audio: null, lock: null };
{
  const endAt = saved.read();
  // Horário antigo demais é de outro preparo. Se o tempo acabou com o app fechado, mostra "acabou" sem tocar.
  if (endAt && Date.now() - endAt < TIMER_STALE_MS) Object.assign(timer, { endAt, rang: endAt <= Date.now() });
  else saved.write(0);
}

const timerState = () => (!timer.endAt ? 'idle' : Date.now() < timer.endAt ? 'running' : 'done');
const clockText = (ms) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

function beep() {
  const ctx = timer.audio;
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    for (const at of [0, 0.25, 0.5]) {
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      tone.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t + at);
      gain.gain.exponentialRampToValueAtTime(0.5, t + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.2);
      tone.connect(gain).connect(ctx.destination);
      tone.start(t + at);
      tone.stop(t + at + 0.22);
    }
  } catch {}
}

function releaseScreen() {
  timer.lock?.release?.().catch(() => {});
  timer.lock = null;
}

function startAlarm() {
  let rounds = 0;
  const ring = () => {
    beep();
    // O navegador só deixa vibrar depois de um toque na página.
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.([300, 150, 300]);
    if (++rounds >= 40) stopAlarm(); // um minuto tocando, no máximo
  };
  ring();
  timer.alarm = setInterval(ring, 1500);
}

function stopAlarm() {
  clearInterval(timer.alarm);
  timer.alarm = 0;
  releaseScreen();
  document.querySelector('.toast')?.remove();
  paintTimer();
}

function clearTimer() {
  timer.endAt = 0;
  timer.rang = false;
  saved.write(0);
  stopAlarm();
}

function startTimer(minutes) {
  timer.endAt = Date.now() + minutes * 60_000;
  timer.rang = false;
  saved.write(timer.endAt);
  // O som só é liberado pelo navegador a partir de um toque: este.
  try {
    timer.audio ??= new (window.AudioContext || window.webkitAudioContext)();
    timer.audio.resume();
  } catch {}
  navigator.wakeLock
    ?.request('screen')
    .then((lock) => {
      timer.lock = lock;
    })
    .catch(() => {});
  paintTimer();
}

/** Aviso para quando o tempo acaba com a pessoa em outra tela do app. */
function showToast() {
  if (document.querySelector('.toast')) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'alert');
  toast.innerHTML = `<strong>Time’s up.</strong><span>Your mixture has finished chilling.</span>
    <div><button class="btn small" type="button" data-act="open">Back to preparation</button><button class="btn small secondary" type="button" data-act="stop">Stop alarm</button></div>`;
  toast.addEventListener('click', (event) => {
    const action = event.target.closest('[data-act]')?.dataset.act;
    if (!action) return;
    stopAlarm();
    if (action === 'open' && S) go('#/prep');
  });
  document.body.append(toast);
}

function paintTimer() {
  const zone = document.querySelector('#timer-zone');
  if (!zone) return;
  const state = timerState();
  const key = `${state}${timer.alarm ? '-ringing' : ''}`;
  if (zone.dataset.state !== key) {
    zone.dataset.state = key;
    const label = {
      idle: 'Ready to start',
      running: 'Keep this screen open. An alarm will sound when the time is up.',
      done: 'Time’s up. Your mixture is ready for the next step.',
    }[state];
    const buttons = {
      idle: `${primary('Start timer', 'data-act="start"', icon.clock)}${secondary('Next step', 'data-act="next"')}`,
      running: `${secondary('Next step', 'data-act="next"')}<button class="text-btn center" type="button" data-act="reset">Reset timer</button>`,
      done: `${timer.alarm ? secondary('Stop alarm', 'data-act="stop"', icon.close) : ''}${primary('Next step', 'data-act="next"')}`,
    }[state];
    zone.innerHTML = `
      <div class="timer ${state}">
        <strong id="timer-time" role="timer"></strong>
        <span role="status">${label}</span>
      </div>
      ${buttons}`;
  }
  const left = state === 'idle' ? Number(zone.dataset.minutes) * 60_000 : timer.endAt - Date.now();
  zone.querySelector('#timer-time').textContent = clockText(left);
}

function mountTimer(zone, onNext) {
  zone.addEventListener('click', (event) => {
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const action = button.dataset.act;
    if (action === 'start') startTimer(Number(zone.dataset.minutes));
    else if (action === 'reset') clearTimer();
    else if (action === 'stop') stopAlarm();
    else if (action === 'next') onNext(button);
  });
  paintTimer();
}

setInterval(() => {
  if (!timer.endAt) return;
  if (Date.now() >= timer.endAt && !timer.rang) {
    timer.rang = true;
    startAlarm();
    if (!document.querySelector('#timer-zone')) showToast();
  }
  paintTimer();
}, 250);

// ---------- Registro diário ----------

const noteField = (value, max) => `
  <label for="note">How did you take it? <span class="optional">(optional)</span></label>
  <div class="note-field">
    <textarea id="note" rows="4" maxlength="${max}" placeholder="Add a note about today’s routine...">${esc(value)}</textarea>
    <span class="counter" id="count" aria-hidden="true"></span>
  </div>`;

function wireNote() {
  const note = $('#note');
  const paint = () => {
    $('#count').textContent = `${note.value.length} / ${note.maxLength}`;
  };
  note.addEventListener('input', paint);
  paint();
}

/** Botão "+ Add photos": abre a escolha de arquivos e entrega cada foto já reduzida. */
function wirePhotoPicker(status, room, onPhoto) {
  const input = $('#files');
  $('#add').addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    status.textContent = '';
    for (const file of files) {
      if (room() <= 0) {
        status.textContent = 'That’s the maximum number of photos for one day.';
        break;
      }
      try {
        await onPhoto(await shrinkImage(file, PHOTO_SIDE));
      } catch (err) {
        if (handled(err)) return;
        status.textContent = err.message;
      }
    }
  });
}

const photoPicker = `
  <button class="add-photos" type="button" id="add">${icon.plus}<span>Add photos</span></button>
  <input type="file" id="files" accept="image/*" multiple hidden>`;

function checkinScreen() {
  if (S.today.recorded) return go('#/done');
  const MAX_PHOTOS = S.today.maxPhotos;
  const picked = []; // fotos escolhidas, ainda só neste aparelho: { blob, url }
  shell(
    'home',
    `<p class="pill">Today · ${fmtDay(S.today.date)}</p>
     <h1>Record your day</h1>
     <label class="choice big"><input type="checkbox" id="confirm"><span>I took my daily honey today.<small>${esc(S.recipe.dose)}</small></span></label>
     ${noteField('', S.today.noteMax)}
     <p class="label">Photos <span class="optional">(optional)</span></p>
     <div class="thumbs" id="thumbs"></div>
     ${photoPicker}
     <p class="hint">Only you can see your notes and photos.</p>
     <p class="status" id="status" role="status" aria-live="polite"></p>
     ${primary('Save today’s record', 'id="save" disabled', icon.check)}
     <p class="earn">${icon.star}<span>+100 points after saving</span></p>`,
    ['#/home', 'Today’s routine'],
  );
  const save = $('#save');
  const confirm = $('#confirm');
  const status = $('#status');
  const thumbs = $('#thumbs');
  wireNote();

  const paintThumbs = () => {
    thumbs.innerHTML = picked
      .map((p, i) => `<div class="thumb"><img src="${p.url}" alt="Photo ${i + 1}"><button type="button" data-remove="${i}" aria-label="Remove photo ${i + 1}">${icon.close}</button></div>`)
      .join('');
    $('#add').hidden = picked.length >= MAX_PHOTOS;
  };
  thumbs.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    const [gone] = picked.splice(Number(button.dataset.remove), 1);
    URL.revokeObjectURL(gone.url);
    paintThumbs();
  });
  wirePhotoPicker(status, () => MAX_PHOTOS - picked.length, (blob) => {
    picked.push({ blob, url: URL.createObjectURL(blob) });
    paintThumbs();
  });

  confirm.addEventListener('change', () => {
    save.disabled = !confirm.checked;
  });
  save.addEventListener('click', async () => {
    const label = save.innerHTML;
    save.disabled = true;
    save.textContent = 'Saving…';
    status.textContent = '';
    try {
      // A tela de conclusão só aparece depois de o servidor confirmar o registro.
      lastCheckin = await api('checkin', { method: 'POST', body: { confirmed: true, note: $('#note').value } });
    } catch (err) {
      if (handled(err)) return;
      status.textContent = err.status >= 400 && err.status < 500 ? err.message : 'We couldn’t save your record. Try again.';
      save.innerHTML = label;
      save.disabled = !confirm.checked;
      return;
    }
    // O registro e os pontos já estão salvos. Foto que falhar pode ser enviada de novo pelo registro de hoje.
    let failed = 0;
    for (const [i, photo] of picked.entries()) {
      save.textContent = `Sending photo ${i + 1} of ${picked.length}…`;
      try {
        await api('checkin/photos', { method: 'POST', image: photo.blob });
      } catch {
        failed++;
      }
      URL.revokeObjectURL(photo.url);
    }
    lastCheckin.failedPhotos = failed;
    try {
      await refresh();
    } catch (err) {
      if (handled(err)) return;
      S.today.recorded = true;
    }
    go('#/done');
  });
}

function doneScreen() {
  if (!S.today.recorded) return go('#/checkin');
  const mine = lastCheckin?.date === S.today.date ? lastCheckin : null;
  const awarded = !!mine && mine.pointsAwarded > 0;
  const failed = mine?.failedPhotos || 0;
  lastCheckin = null;
  shell(
    'home',
    `<div class="done-mark">${icon.check}</div>
     <h1>Today’s record<br>is saved.</h1>
     <p class="lead">${awarded ? 'Well done. You recorded your daily honey.' : 'Your record for today is already saved.'}</p>
     <div class="award">${icon.star}<div><strong>${awarded ? '+100 points' : `${num(S.points.totalPoints)} points`}</strong><span>${awarded ? `${num(S.points.totalPoints)} total participation points` : 'Total participation points'}</span></div></div>
     ${failed ? `<p class="status">${failed === 1 ? 'One photo' : `${failed} photos`} couldn’t be sent. You can add ${failed === 1 ? 'it' : 'them'} again from today’s record.</p>` : ''}
     <p class="lead">Come back tomorrow for your next record.</p>
     ${primaryLink('Back to Home', '#/home', icon.home)}
     <a class="text-btn center" href="#/day/${S.today.date}">View today’s record</a>`,
  );
}

/** Registro de um dia: relato e fotos. O de hoje pode ser editado; os anteriores só permitem remover fotos. */
async function dayScreen(date) {
  const here = location.hash;
  const back = date === S.today.date ? ['#/home', 'Home'] : ['#/progress', 'My progress'];
  shell('progress', '<h1>Daily record</h1><p class="lead" role="status">Loading…</p>', back);
  let d;
  try {
    d = await api(`day?date=${date}`);
  } catch (err) {
    if (handled(err) || location.hash !== here) return;
    shell('progress', `<h1>Daily record</h1><p class="status">${esc(err.message)}</p>${primary('Try again', 'id="retry"')}`, back);
    $('#retry').addEventListener('click', () => dayScreen(date));
    return;
  }
  if (location.hash !== here) return;
  if (!d.recorded) {
    shell(
      'progress',
      `<p class="pill">${fmtLongDay(d.date)}</p>
       <h1>No record for this day</h1>
       ${d.editable ? primaryLink('Record today', '#/checkin', icon.check) : primaryLink('Back to my progress', '#/progress')}`,
      back,
    );
    return;
  }

  const photoList = () =>
    d.photos
      .map((p, i) => `<div class="thumb"><a href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.url)}" alt="Photo ${i + 1} of this record" loading="lazy"></a><button type="button" data-remove="${esc(p.id)}" aria-label="Remove photo ${i + 1}">${icon.close}</button></div>`)
      .join('');
  const note = d.editable
    ? `${noteField(d.note ?? '', d.noteMax)}${secondary('Save note', 'id="save-note"', icon.check)}`
    : d.note
      ? `<section class="card pad"><h2>Your note</h2><p class="note-text">${esc(d.note)}</p></section>`
      : '<p class="muted">No note for this day.</p>';
  shell(
    'progress',
    `<p class="pill">${d.editable ? `Today · ${fmtDay(d.date)}` : fmtLongDay(d.date)}</p>
     <h1>${d.editable ? 'Today’s record' : 'Daily record'}</h1>
     <p class="recorded">${icon.check}<span>You took your daily honey. +100 points</span></p>
     ${note}
     <p class="label">Photos</p>
     <div class="thumbs" id="thumbs">${photoList()}</div>
     <p class="muted" id="no-photos"${d.photos.length ? ' hidden' : ''}>No photos for this day.</p>
     ${d.editable ? photoPicker : ''}
     <p class="hint">Only you can see your notes and photos.</p>
     <p class="status" id="status" role="status" aria-live="polite"></p>`,
    back,
  );
  const status = $('#status');
  const thumbs = $('#thumbs');
  const paint = () => {
    thumbs.innerHTML = photoList();
    $('#no-photos').hidden = d.photos.length > 0;
    if (d.editable) $('#add').hidden = d.photos.length >= d.maxPhotos;
  };
  paint();

  // Remover pede um segundo toque no mesmo botão, para não apagar por engano.
  thumbs.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    if (!button.classList.contains('armed')) {
      button.classList.add('armed');
      button.textContent = 'Remove?';
      return;
    }
    button.disabled = true;
    status.textContent = '';
    try {
      await api(`photos/${button.dataset.remove}`, { method: 'DELETE' });
      d.photos = d.photos.filter((p) => p.id !== button.dataset.remove);
      paint();
    } catch (err) {
      if (handled(err)) return;
      status.textContent = err.message;
      paint();
    }
  });

  if (!d.editable) return;
  wireNote();
  $('#save-note').addEventListener('click', (event) =>
    act(event.currentTarget, 'Saving…', status, async () => {
      d.note = (await api('checkin/today', { method: 'PUT', body: { note: $('#note').value } })).note;
      status.classList.add('ok');
      status.textContent = 'Note saved.';
    }),
  );
  $('#note').addEventListener('input', () => {
    status.classList.remove('ok');
    status.textContent = '';
  });
  wirePhotoPicker(status, () => d.maxPhotos - d.photos.length, async (blob) => {
    status.classList.remove('ok');
    status.textContent = 'Sending photo…';
    d.photos.push(await api('checkin/photos', { method: 'POST', image: blob }));
    status.textContent = '';
    paint();
  });
}

// ---------- Progresso ----------

const shiftMonth = (month, delta) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

async function progressScreen(month) {
  if (!month) shell('progress', '<h1>My progress</h1><p class="lead" role="status">Loading…</p>');
  let d;
  try {
    d = await api(`progress${month ? `?month=${month}` : ''}`);
  } catch (err) {
    if (handled(err)) return;
    shell('progress', `<h1>My progress</h1><p class="status">${esc(err.message)}</p>${primary('Try again', 'id="retry"')}`);
    $('#retry').addEventListener('click', () => progressScreen(month));
    return;
  }
  const [y, m] = d.month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // semana começa na segunda
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const title = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(first);
  const recorded = new Set(d.days);
  let cells = '<span></span>'.repeat(lead);
  for (let day = 1; day <= count; day++) {
    const date = `${d.month}-${String(day).padStart(2, '0')}`;
    const classes = ['day'];
    const notes = [];
    if (recorded.has(date)) classes.push('recorded'), notes.push('recorded, open record');
    if (date === d.today) classes.push('today'), notes.push('today');
    if (date > d.today) classes.push('future');
    const label = `${monthName} ${day}${notes.length ? `, ${notes.join(', ')}` : ''}`;
    // Dia registrado abre o relato e as fotos daquele dia.
    cells += recorded.has(date)
      ? `<a class="${classes.join(' ')}" href="#/day/${date}" aria-label="${label}">${day}</a>`
      : `<span class="${classes.join(' ')}" aria-label="${label}">${day}</span>`;
  }
  shell(
    'progress',
    `<h1>My progress</h1>
     <p class="lead">${d.daysRecorded ? 'Your routine keeps going.' : 'Record your first day to start your history.'}</p>
     <div class="total">${icon.star}<strong>${num(d.totalPoints)}</strong><span>Total participation points</span></div>
     <div class="pair">
       <div class="card stat"><strong>${num(d.daysRecorded)}</strong><span>Days recorded</span></div>
       <div class="card stat"><strong>${num(d.monthCount)}</strong><span>${d.month === d.currentMonth ? 'This month' : monthName}</span></div>
     </div>
     <section class="card calendar" aria-label="${title}">
       <div class="row-head">
         <h2>${title}</h2>
         <div class="month-nav">
           <button type="button" id="prev" aria-label="Previous month"${d.month <= d.firstMonth ? ' disabled' : ''}>${icon.left}</button>
           <button type="button" id="next" aria-label="Next month"${d.month >= d.currentMonth ? ' disabled' : ''}>${icon.next}</button>
         </div>
       </div>
       <div class="grid head" aria-hidden="true"><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div>
       <div class="grid">${cells}</div>
     </section>
     <p class="hint">Blue: recorded · Filled circle: today · Tap a recorded day to see your note and photos.</p>`,
  );
  $('#prev').addEventListener('click', () => progressScreen(shiftMonth(d.month, -1)));
  $('#next').addEventListener('click', () => progressScreen(shiftMonth(d.month, 1)));
}

// ---------- Serviços ----------

function servicesScreen() {
  const s = S.services;
  const notice = s.overdue
    ? 'We’re still preparing your VIP services. We’ll let you know here as soon as they’re available. If you need help in the meantime, contact support from your profile.'
    : 'Available within 7 days of your first sign-in.';
  const expected = !s.overdue && s.unlockAt ? `<p class="muted">Expected by ${fmtDateTime(s.unlockAt)}.</p>` : '';
  shell(
    'services',
    `<h1>Services</h1>
     <p class="lead">Your VIP benefits, in one place.</p>
     <div class="notice">${icon.lock}<div><p>${notice}</p>${expected}</div></div>
     <ul class="services">
       ${s.items.map((name) => `<li class="card">${icon.lock}<div><strong>${esc(name)}</strong><span>Available soon</span></div><button type="button" class="btn small" disabled>Open</button></li>`).join('')}
     </ul>`,
  );
}

// ---------- Perfil ----------

function profileScreen() {
  const sub = S.subscription;
  const canceled = sub.status === 'canceled';
  const name = S.account.name;
  const hasPhoto = !!S.account.avatar;
  shell(
    'profile',
    `<h1>My profile</h1>
     <p class="lead">Your account, preferences and support.</p>
     <div class="card person">
       <button class="avatar-btn" type="button" id="avatar-pick" aria-label="${hasPhoto ? 'Change profile photo' : 'Add profile photo'}">${avatarMark()}<span class="avatar-badge">${icon.camera}</span></button>
       <a class="person-link" href="#/profile/edit"><div><strong>${esc(name || 'Add your name')}</strong><span class="link">Edit profile</span></div>${icon.next}</a>
     </div>
     <input type="file" id="avatar-file" accept="image/*" hidden>
     <div class="photo-actions">
       <button class="text-btn" type="button" id="avatar-change">${icon.camera}<span>${hasPhoto ? 'Change photo' : 'Add profile photo'}</span></button>
       ${hasPhoto ? '<button class="text-btn quiet" type="button" id="avatar-remove">Remove photo</button>' : ''}
     </div>
     <div class="sub ${canceled ? 'warn' : ''}"><strong>${canceled ? 'Subscription canceled' : 'Subscription active'}</strong>
       <span>${canceled ? `Your access continues until ${fmtDate(sub.currentPeriodEnd)}.` : 'Your daily routine is available'}</span></div>
     <div class="card menu">
       <a href="#/profile/accessibility"><span class="menu-icon">${icon.sliders}</span><div><strong>Accessibility</strong><span>Text size and contrast</span></div>${icon.next}</a>
       <a href="mailto:${esc(S.supportEmail)}"><span class="menu-icon">${icon.help}</span><div><strong>Contact support</strong><span>Help with your account</span></div>${icon.next}</a>
       <a href="#/profile/privacy"><span class="menu-icon">${icon.lock}</span><div><strong>Privacy &amp; data</strong><span>Manage your information</span></div>${icon.next}</a>
       <a href="/terms"><span class="menu-icon">${icon.book}</span><div><strong>Terms of Use</strong><span>The rules for using MindRenew</span></div>${icon.next}</a>
       <a href="/privacy"><span class="menu-icon">${icon.book}</span><div><strong>Privacy Policy</strong><span>How we handle your information</span></div>${icon.next}</a>
     </div>
     <p class="status" id="status" role="status" aria-live="polite"></p>
     <button class="text-btn" type="button" id="signout">${icon.out}<span>Sign out</span></button>`,
  );
  const status = $('#status');
  const input = $('#avatar-file');
  const pick = () => input.click();
  $('#avatar-pick').addEventListener('click', pick);
  $('#avatar-change').addEventListener('click', pick);
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    status.textContent = 'Saving your photo…';
    try {
      S.account.avatar = (await api('avatar', { method: 'PUT', image: await shrinkImage(file, AVATAR_SIDE, true) })).avatar;
      profileScreen();
    } catch (err) {
      if (!handled(err)) status.textContent = err.message;
    }
  });
  $('#avatar-remove')?.addEventListener('click', (event) =>
    act(event.currentTarget, 'Removing…', status, async () => {
      await api('avatar', { method: 'DELETE' });
      S.account.avatar = null;
      profileScreen();
    }),
  );
  $('#signout').addEventListener('click', (event) => signOut(event.currentTarget, status));
}

function editProfileScreen() {
  shell(
    'profile',
    `<h1>Edit profile</h1>
     <p class="lead">Signed in as ${esc(S.account.email)}</p>
     <form id="profile" novalidate>
       ${profileFields(S.profile)}
       <p class="status" id="status" role="status" aria-live="polite"></p>
       <button class="btn" type="submit"><span>Save changes</span>${icon.check}</button>
     </form>`,
    ['#/profile', 'My profile'],
  );
  const form = $('#profile');
  wireProfileFields(form);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    act(form.querySelector('button[type=submit]'), 'Saving…', $('#status'), async () => {
      await api('profile', { method: 'PUT', body: readProfile(form) });
      await refresh();
      go('#/profile');
    });
  });
}

function accessibilityScreen() {
  const size = S.account.textSize;
  const radio = (value, label) => `<label class="choice"><input type="radio" name="textSize" value="${value}"${size === value ? ' checked' : ''}><span>${label}</span></label>`;
  shell(
    'profile',
    `<h1>Accessibility</h1>
     <p class="lead">Changes are saved to your account.</p>
     <form id="prefs">
       <fieldset><legend>Text size</legend>${radio('normal', 'Standard')}${radio('large', 'Large')}${radio('xlarge', 'Extra large')}</fieldset>
       <fieldset><legend>Contrast</legend>
         <label class="choice"><input type="checkbox" name="highContrast"${S.account.highContrast ? ' checked' : ''}><span>Higher contrast</span></label>
       </fieldset>
       <p class="status ok" id="status" role="status" aria-live="polite"></p>
     </form>`,
    ['#/profile', 'My profile'],
  );
  const form = $('#prefs');
  form.addEventListener('change', async () => {
    const status = $('#status');
    const body = { textSize: form.elements.textSize.value, highContrast: form.elements.highContrast.checked };
    try {
      await api('preferences', { method: 'PUT', body });
      S.account.textSize = body.textSize;
      S.account.highContrast = body.highContrast;
      applyPreferences();
      status.textContent = 'Saved.';
    } catch (err) {
      if (!handled(err)) status.textContent = err.message;
    }
  });
}

function privacyScreen() {
  shell(
    'profile',
    `<h1>Privacy &amp; data</h1>
     <p class="lead">Your information belongs to you. Read how we handle it in the <a href="/privacy">Privacy Policy</a>.</p>
     <section class="card pad">
       <h2>Download my data</h2>
       <p>A file with your profile answers, your daily records and notes, links to your photos, and your preparations.</p>
       <a class="btn secondary" href="/api/export" download><span>Download my data</span>${icon.download}</a>
     </section>
     <section class="card pad">
       <h2>Delete my usage data</h2>
       <p>This permanently removes your profile answers and photo, your daily records with their notes and photos, points, preparations and preferences. Your subscription isn’t affected, and you’ll be signed out.</p>
       <label for="confirm-delete">Type DELETE to confirm</label>
       <input id="confirm-delete" type="text" autocomplete="off" autocapitalize="characters" maxlength="6">
       <p class="status" id="status" role="status" aria-live="polite"></p>
       <button class="btn danger" type="button" id="delete" disabled><span>Delete my usage data</span></button>
     </section>`,
    ['#/profile', 'My profile'],
  );
  const input = $('#confirm-delete');
  const button = $('#delete');
  input.addEventListener('input', () => {
    button.disabled = input.value.trim() !== 'DELETE';
  });
  button.addEventListener('click', () =>
    act(button, 'Deleting…', $('#status'), async () => {
      await api('delete-data', { method: 'POST', body: { confirm: 'DELETE' } });
      S = null;
      applyPreferences();
      location.hash = '';
      loginScreen('Your usage data has been deleted.');
    }),
  );
}

// ---------- Rotas ----------

const ROUTES = {
  home: homeScreen,
  recipe: recipeScreen,
  prep: prepScreen,
  steps: () => stepsScreen(1),
  'prep-done': prepDoneScreen,
  checkin: checkinScreen,
  done: doneScreen,
  progress: () => progressScreen(),
  services: servicesScreen,
  profile: profileScreen,
  'profile/edit': editProfileScreen,
  'profile/accessibility': accessibilityScreen,
  'profile/privacy': privacyScreen,
};

function route() {
  const path = location.hash.replace(/^#\/?/, '');
  const day = /^day\/(\d{4}-\d{2}-\d{2})$/.exec(path);
  // As etapas do preparo são medidas uma a uma dentro de stepsScreen.
  if (path !== 'steps') track('view', day ? 'day/:date' : ROUTES[path] ? path : 'home');
  if (day) return dayScreen(day[1]);
  (ROUTES[path] || homeScreen)();
}

function guard() {
  if (!S) return loginScreen();
  if (!S.subscription.hasAccess) return noAccessScreen();
  if (!S.account.onboarded) return onboardingScreen();
  route();
}

window.addEventListener('hashchange', () => {
  if (S) guard();
});

try {
  supportEmail = (await api('config')).supportEmail;
} catch {}

try {
  await refresh();
  guard();
} catch (err) {
  if (err.status === 401) loginScreen();
  else {
    app.innerHTML = `<main class="boot"><p role="status">${esc(err.message)}</p><button class="btn" type="button" id="reload"><span>Try again</span></button></main>`;
    $('#reload').addEventListener('click', () => location.reload());
  }
}
