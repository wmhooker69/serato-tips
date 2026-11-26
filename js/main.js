document.addEventListener('DOMContentLoaded', () => {
  initNav();
  initFooterYear();
  initHeroImage();
  initTyping();
  initFilter();
  initProjectsData();
  initContactForm();
});

/* ===== Navigation: highlight current page + hamburger ===== */
function initNav() {
  const current = location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav-links a').forEach(link => {
    if (link.getAttribute('href') === current) {
      link.classList.add('active');
      link.setAttribute('aria-current', 'page');
    }
  });

  const toggle = document.querySelector('.nav-toggle');
  const menu = document.querySelector('.nav-links');
  if (!toggle || !menu) return;

  toggle.addEventListener('click', () => {
    const open = menu.classList.toggle('open');
    toggle.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  });

  // Close the menu after choosing a link or when resizing to desktop
  menu.querySelectorAll('a').forEach(a => a.addEventListener('click', closeMenu));
  window.addEventListener('resize', () => { if (window.innerWidth > 720) closeMenu(); });

  function closeMenu() {
    menu.classList.remove('open');
    toggle.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
  }
}

function initFooterYear() {
  document.querySelectorAll('.year').forEach(el => { el.textContent = new Date().getFullYear(); });
}

/* ===== Homepage: show a placeholder if the banner photo is missing ===== */
function initHeroImage() {
  const img = document.getElementById('hero-img');
  if (!img) return;
  const fail = () => { img.remove(); document.querySelector('.page-banner').classList.add('no-image'); };
  if (img.complete && img.naturalWidth === 0) fail();
  else img.addEventListener('error', fail);
}

/* ===== Homepage: typing animation ===== */
function initTyping() {
  const el = document.getElementById('typing-text');
  if (!el) return;
  const text = el.dataset.text || '';

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = text;
    return;
  }

  let i = 0;
  (function type() {
    el.textContent = text.slice(0, ++i);
    if (i < text.length) {
      const ch = text[i - 1];
      setTimeout(type, /[.,—]/.test(ch) ? 220 : 35);
    }
  })();
}

/* ===== Projects: category filter ===== */
function initFilter() {
  const buttons = document.querySelectorAll('.filter-btn');
  const sections = document.querySelectorAll('.category');
  if (!buttons.length) return;

  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      buttons.forEach(b => b.classList.toggle('active', b === btn));
      const filter = btn.dataset.filter;
      sections.forEach(sec => {
        sec.classList.toggle('hidden', filter !== 'all' && sec.dataset.category !== filter);
      });
    });
  });
}

/* ===================================================================
   Projects: ratings & comments (stored on the server, shared by everyone)
   Unsent typing and star picks reset on reload; saved data is reloaded
   from the server each visit.
   =================================================================== */
const MAX_WORDS = 300;

let serverData = { reviews: {}, picks: [], poolRatings: {} };
const reviewRenderers = new Map(); // card id -> render()
const poolRenderers = [];
let serverOnline = false;
let apiBase = null; // '' = same server as the page, or 'http://localhost:3000'

const IS_LOCAL = location.protocol === 'file:' || ['localhost', '127.0.0.1', ''].includes(location.hostname);
const OFFLINE_MSG = IS_LOCAL
  ? 'Can\'t reach the ratings server. Start it with "npm start" in the project folder, then try again.'
  : 'Can\'t reach the ratings server right now. Please try again in a moment.';

// The page may be opened from the Node server itself, from a file (file://),
// or from a preview tool like VS Code Live Server. Try each place the API could be.
function apiCandidates() {
  const local = 'http://localhost:3000';
  if (!location.protocol.startsWith('http')) return [local];
  return IS_LOCAL ? ['', local] : [''];
}

async function connectToServer() {
  for (const base of apiCandidates()) {
    try {
      const data = await apiRequest('/api/data', undefined, base);
      apiBase = base;
      serverOnline = true;
      setServerStatus('');
      applyData(data);
      return true;
    } catch { /* try the next candidate */ }
  }
  serverOnline = false;
  setServerStatus(OFFLINE_MSG);
  return false;
}

// Called before every submit so starting the server later just works.
async function ensureServer() {
  if (serverOnline) return true;
  return connectToServer();
}

async function apiRequest(url, body, base = apiBase ?? '') {
  let res;
  try {
    res = await fetch(base + url, body === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
    });
  } catch {
    serverOnline = false;
    setServerStatus(OFFLINE_MSG);
    throw new Error(OFFLINE_MSG);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON: wrong server */ }
  if (!data) throw new Error(`${OFFLINE_MSG} (got HTTP ${res.status} from a server that isn't the ratings server)`);
  if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
  return data;
}

function applyData(data) {
  serverData = { reviews: {}, picks: [], poolRatings: {}, ...data };
  serverData.picks.forEach(pick => { if (!reviewRenderers.has(pick.id)) addPickCard(pick); });
  reviewRenderers.forEach(render => render());
  poolRenderers.forEach(render => render());
  renderOverallRating();
}

function setServerStatus(message) {
  const el = document.getElementById('server-status');
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

async function initProjectsData() {
  if (!document.getElementById('overall-rating')) return; // not on the projects page

  document.querySelectorAll('.card .review-box').forEach(box => initReviewBox(box.closest('.card')));
  initPoolRatings();
  initClientPicks();
  renderOverallRating();

  setServerStatus('Loading ratings and comments…');
  await connectToServer();
}

function countWords(str) {
  const trimmed = str.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function starString(n) {
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

/* Reusable 1–5 star picker. Click the same star again to clear it. */
function createStarInput({ ariaLabel, labelFor, onChange }) {
  const wrap = document.createElement('div');
  wrap.className = 'rating';
  wrap.setAttribute('role', 'radiogroup');
  wrap.setAttribute('aria-label', ariaLabel);

  let value = 0;
  const stars = [];
  for (let n = 1; n <= 5; n++) {
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'star';
    star.textContent = '★';
    star.setAttribute('role', 'radio');
    star.setAttribute('aria-label', `${n} star${n > 1 ? 's' : ''}`);
    star.addEventListener('mouseenter', () => { if (!star.disabled) paint(n); });
    star.addEventListener('click', () => {
      set(value === n ? 0 : n);
      if (onChange) onChange(value);
    });
    stars.push(star);
    wrap.appendChild(star);
  }

  const label = document.createElement('span');
  label.className = 'rating-label';
  wrap.appendChild(label);
  wrap.addEventListener('mouseleave', () => paint(value));

  function paint(v) {
    stars.forEach((s, i) => {
      s.classList.toggle('filled', i < v);
      s.setAttribute('aria-checked', String(i + 1 === value));
    });
    label.textContent = labelFor(value);
  }
  function set(v) { value = v; paint(v); }
  function setDisabled(flag) { stars.forEach(s => { s.disabled = flag; }); }

  paint(0);
  return { el: wrap, get value() { return value; }, set, setDisabled, refreshLabel: () => paint(value) };
}

/* Textarea word counter that blocks going past MAX_WORDS. */
function attachWordLimit(textarea, counter, onUpdate) {
  const update = () => {
    let words = countWords(textarea.value);
    if (words > MAX_WORDS) {
      // Trim back to the first 300 words (handles typing and pasting)
      textarea.value = textarea.value.trim().split(/\s+/).slice(0, MAX_WORDS).join(' ');
      words = MAX_WORDS;
    }
    counter.textContent = `${words} / ${MAX_WORDS} words`;
    counter.classList.toggle('limit', words >= MAX_WORDS);
    if (onUpdate) onUpdate(words);
  };
  textarea.addEventListener('keydown', e => {
    const ch = e.key === 'Enter' ? '\n' : e.key;
    if (countWords(textarea.value) >= MAX_WORDS && /^\s$/.test(ch)) e.preventDefault();
  });
  textarea.addEventListener('input', update);
  update();
  return update;
}

function averageOf(ratings) {
  const rated = ratings.filter(r => r > 0);
  const avg = rated.length ? rated.reduce((sum, r) => sum + r, 0) / rated.length : 0;
  return { avg, count: rated.length };
}

function paintAvg(container, ratings, emptyText = 'No ratings yet') {
  const { avg, count } = averageOf(ratings);
  container.querySelector('.avg-fill').style.width = `${(avg / 5) * 100}%`;
  container.querySelector('.avg-text').textContent = count
    ? `${avg.toFixed(1)} avg · ${count} rating${count > 1 ? 's' : ''}`
    : emptyText;
}

const reviewsFor = id => serverData.reviews[id] || [];

/* Overall average across every equipment card (recommended + client picks). */
function renderOverallRating() {
  const panel = document.getElementById('overall-rating');
  if (!panel) return;
  const all = [...reviewRenderers.keys()].flatMap(id => reviewsFor(id).map(r => r.rating));
  const { avg, count } = averageOf(all);
  panel.querySelector('.avg-fill').style.width = `${(avg / 5) * 100}%`;
  panel.querySelector('.overall-score').textContent = count ? `${avg.toFixed(1)} / 5` : '—';
  panel.querySelector('.overall-count').textContent = count
    ? `Based on ${count} rating${count > 1 ? 's' : ''} across ${reviewRenderers.size} items`
    : 'No ratings yet. Rate the gear below!';
}

/* Builds the rating + comment widget inside a card's .review-box */
function initReviewBox(card) {
  const id = card.dataset.id;
  const box = card.querySelector('.review-box');

  box.innerHTML = `
    <div class="avg-rating">
      <div class="avg-bar"><span class="avg-fill"></span></div>
      <span class="avg-text"></span>
    </div>
    <span class="field-label">Your rating</span>
    <div class="star-slot"></div>
    <label class="field-label" for="c-${id}">Your comments</label>
    <textarea id="c-${id}" class="comment-input" rows="3" placeholder="Share your thoughts (max 300 words)..."></textarea>
    <div class="comment-meta">
      <span class="word-count">0 / ${MAX_WORDS} words</span>
      <button type="button" class="btn btn-small save-comment">Post</button>
    </div>
    <p class="post-error" aria-live="polite"></p>
    <ul class="comment-list"></ul>`;

  const textarea = box.querySelector('.comment-input');
  const button = box.querySelector('.save-comment');
  const list = box.querySelector('.comment-list');
  const errorEl = box.querySelector('.post-error');
  const name = card.querySelector('h3').textContent;
  let sending = false;

  const refreshButton = () => {
    button.disabled = sending || (stars.value === 0 && countWords(textarea.value) === 0);
  };

  const stars = createStarInput({
    ariaLabel: `Rate ${name}`,
    labelFor: v => (v ? `${v}/5` : 'Click to rate'),
    onChange: refreshButton
  });
  box.querySelector('.star-slot').appendChild(stars.el);

  const resetCounter = attachWordLimit(textarea, box.querySelector('.word-count'), refreshButton);

  const render = () => {
    const reviews = reviewsFor(id);
    paintAvg(box, reviews.map(r => r.rating));

    list.innerHTML = '';
    reviews.forEach(r => {
      if (!r.rating && !r.text) return;
      const li = document.createElement('li');
      if (r.rating) {
        const s = document.createElement('span');
        s.className = 'review-stars';
        s.textContent = starString(r.rating);
        li.appendChild(s);
      }
      if (r.text) li.appendChild(document.createTextNode(r.text));
      const time = document.createElement('time');
      time.textContent = new Date(r.date).toLocaleString();
      li.appendChild(time);
      list.appendChild(li);
    });
  };

  button.addEventListener('click', async () => {
    const text = textarea.value.trim();
    if (!text && !stars.value) return;
    sending = true;
    errorEl.textContent = '';
    button.textContent = 'Posting…';
    refreshButton();
    try {
      if (!(await ensureServer())) throw new Error(OFFLINE_MSG);
      applyData(await apiRequest('/api/reviews', { itemId: id, rating: stars.value, text }));
      textarea.value = '';
      stars.set(0);
      resetCounter();
    } catch (err) {
      errorEl.textContent = err.message;
    } finally {
      sending = false;
      button.textContent = 'Post';
      refreshButton();
    }
  });

  reviewRenderers.set(id, render);
  refreshButton();
  render();
}

/* Record pools: each visitor can rate once per page view; everyone sees the average */
function initPoolRatings() {
  document.querySelectorAll('.rating[data-id]').forEach(slot => {
    const poolId = slot.dataset.id;
    const wrap = document.createElement('div');
    wrap.className = 'pool-rating';
    wrap.innerHTML = `
      <div class="avg-rating">
        <div class="avg-bar"><span class="avg-fill"></span></div>
        <span class="avg-text"></span>
      </div>`;
    const errorEl = document.createElement('p');
    errorEl.className = 'post-error';
    errorEl.setAttribute('aria-live', 'polite');

    let submitted = 0;
    const stars = createStarInput({
      ariaLabel: slot.getAttribute('aria-label') || 'Rate this pool',
      labelFor: v => (submitted ? `Thanks! You rated ${submitted}/5` : v ? `Sending ${v}/5…` : 'Rate this pool'),
      onChange: async v => {
        if (!v || submitted) return;
        stars.setDisabled(true);
        errorEl.textContent = '';
        try {
          if (!(await ensureServer())) throw new Error(OFFLINE_MSG);
          const data = await apiRequest(`/api/pools/${encodeURIComponent(poolId)}/ratings`, { rating: v });
          submitted = v;
          applyData(data);
        } catch (err) {
          errorEl.textContent = err.message;
          stars.setDisabled(false);
        }
        stars.set(submitted);
      }
    });

    wrap.append(stars.el, errorEl);
    slot.replaceWith(wrap);
    poolRenderers.push(() => paintAvg(wrap, serverData.poolRatings[poolId] || []));
  });
}

/* Client Selections: builds a card from a pick stored on the server */
function addPickCard(pick) {
  const grid = document.getElementById('client-grid');
  const card = document.createElement('article');
  card.className = 'card client-card';
  card.dataset.id = pick.id;

  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.textContent = `${pick.type} · Client pick`;
  const h3 = document.createElement('h3');
  h3.textContent = pick.name;
  const p = document.createElement('p');
  p.textContent = pick.description || 'Recommended by a client.';
  card.append(tag, h3, p);

  const href = safeUrl(pick.link);
  if (href) {
    const a = document.createElement('a');
    a.className = 'card-link';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'View product →';
    card.appendChild(a);
  }

  const box = document.createElement('div');
  box.className = 'review-box';
  card.appendChild(box);

  grid.querySelector('.empty-note')?.remove();
  grid.appendChild(card);
  initReviewBox(card);
  return card;
}

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
}

/* Client Selections: visitors add their own gear with a rating */
function initClientPicks() {
  const form = document.getElementById('pick-form');
  if (!form) return;

  const ratingError = document.getElementById('pick-rating-error');
  const formError = document.getElementById('pick-form-error');
  const submitBtn = form.querySelector('button[type=submit]');
  const stars = createStarInput({
    ariaLabel: 'Your rating for this equipment',
    labelFor: v => (v ? `${v}/5` : 'Click to rate'),
    onChange: v => { if (v) ratingError.textContent = ''; }
  });
  document.getElementById('pick-rating').appendChild(stars.el);

  const setError = (field, msg) => {
    const group = field.closest('.form-group');
    group.classList.toggle('invalid', !!msg);
    group.querySelector('.error-msg').textContent = msg;
  };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const { name, type, description, link } = form.elements;
    const nameVal = name.value.trim();
    const linkVal = link.value.trim();
    let ok = true;

    if (nameVal.length < 2) { setError(name, 'Please enter the equipment name.'); ok = false; }
    else setError(name, '');

    if (linkVal && !safeUrl(linkVal)) { setError(link, 'Enter a full link starting with http:// or https://'); ok = false; }
    else setError(link, '');

    if (!stars.value) { ratingError.textContent = 'Please choose a rating.'; ok = false; }

    if (!ok) return;

    submitBtn.disabled = true;
    submitBtn.textContent = 'Adding…';
    formError.textContent = '';
    try {
      if (!(await ensureServer())) throw new Error(OFFLINE_MSG);
      const result = await apiRequest('/api/picks', {
        name: nameVal,
        type: type.value,
        description: description.value.trim(),
        link: linkVal,
        rating: stars.value
      });
      applyData(result.data);
      form.reset();
      stars.set(0);
      document.querySelector(`#client-grid [data-id="${result.id}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      formError.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Add Selection';
    }
  });
}

/* ===== Contact: client-side validation ===== */
function initContactForm() {
  const form = document.getElementById('contact-form');
  if (!form) return;

  const success = document.getElementById('form-success');
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  const rules = {
    name: v => v.length >= 2 || 'Please enter your name (at least 2 characters).',
    email: v => (v ? emailRe.test(v) || 'Please enter a valid email address.' : 'Email is required.'),
    message: v => v.length >= 10 || 'Message must be at least 10 characters.'
  };

  function validate(field) {
    const result = rules[field.name](field.value.trim());
    const group = field.closest('.form-group');
    const msg = group.querySelector('.error-msg');
    const ok = result === true;
    group.classList.toggle('invalid', !ok);
    group.classList.toggle('valid', ok);
    field.setAttribute('aria-invalid', String(!ok));
    msg.textContent = ok ? '' : result;
    return ok;
  }

  const fields = Object.keys(rules).map(name => form.elements[name]);

  fields.forEach(field => {
    field.addEventListener('blur', () => validate(field));
    field.addEventListener('input', () => {
      success.hidden = true;
      if (field.closest('.form-group').classList.contains('invalid')) validate(field);
    });
  });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const results = fields.map(validate);
    if (results.every(Boolean)) {
      form.reset();
      fields.forEach(f => f.closest('.form-group').classList.remove('valid'));
      success.hidden = false;
    } else {
      fields[results.indexOf(false)].focus();
    }
  });
}
