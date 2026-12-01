(() => {
  'use strict';

  // ---------------- STATE & LOCAL STORAGE (0 account, 100% private on device) ----------------
  const STORE_KEY = 'read_in_vo_state_v1';
  const defaultState = {
    theme: 'paper',
    scale: 1,
    dys: false,
    hints: true,
    follow: true,
    filter: 'all',
    progress: {},   // { [bookId]: { chapterIndex: 0, maxVisited: 0, finished: false } }
    vocab: [],      // [{ word, syn, bookTitle }]
  };

  let state = (() => {
    try {
      return Object.assign({}, defaultState, JSON.parse(localStorage.getItem(STORE_KEY) || '{}'));
    } catch {
      return { ...defaultState };
    }
  })();

  const saveState = () => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch {}
  };

  let catalog = [];
  let bookCache = {};
  let currentBook = null;
  let currentIdx = 0; // 0..chapters.length-1, or chapters.length = Epilogue

  // Audio preloading & follow-along sync state
  const audioBlobUrlCache = new Map();
  let audioLoadToken = 0;
  let audioLoadingPromise = null;
  let sentenceEls = [];
  let activeSentenceEl = null;
  let syncRafId = null;

  // ---------------- DOM REFS ----------------
  const $ = (s) => document.querySelector(s);
  const viewLib = $('#view-library');
  const viewReader = $('#view-reader');
  const shelfGrid = $('#shelf-grid');
  const chapterSelect = $('#chapter-select');
  const readerMain = $('#reader-main');
  const progressFill = $('#reader-progress-fill');
  const settingsPop = $('#settings-popover');
  const btnSettings = $('#btn-settings');
  const audioDock = $('#audio-dock');
  const audioEl = $('#audio-el');
  const audPlay = $('#aud-play');
  const audBack10 = $('#aud-back10');
  const audSeek = $('#aud-seek');
  const audTime = $('#aud-time');
  const audBadge = $('#aud-badge');
  const audSpeed = $('#aud-speed');
  const audFollow = $('#aud-follow');
  const vocabModal = $('#vocab-modal');
  const vocabList = $('#vocab-list');
  const vocabBadge = $('#vocab-count-badge');

  // ---------------- APPLY COMFORT SETTINGS ----------------
  function applySettings() {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.documentElement.setAttribute('data-dys', String(!!state.dys));
    document.documentElement.setAttribute('data-hints', String(!!state.hints));
    document.documentElement.style.setProperty('--reader-scale', String(state.scale));
    $('#font-size-readout').textContent = `${Math.round(state.scale * 100)}%`;
    $('#toggle-dys').checked = !!state.dys;
    $('#toggle-hints').checked = !!state.hints;
    document.querySelectorAll('.theme-swatch').forEach((b) => {
      b.classList.toggle('active', b.dataset.setTheme === state.theme);
    });
    if (audFollow) {
      audFollow.classList.toggle('active', !!state.follow);
      audFollow.setAttribute('aria-pressed', String(!!state.follow));
    }
    vocabBadge.textContent = String(state.vocab.length);
  }

  // ---------------- DATA LOADING (HTTP fetch with offline JS bundle fallback) ----------------
  async function loadCatalog() {
    try {
      const r = await fetch('books/catalog.json');
      if (r.ok) { catalog = await r.json(); return; }
    } catch {}
    if (window.__READ_IN_VO_DATA__) catalog = window.__READ_IN_VO_DATA__.catalog;
  }

  async function loadBook(id) {
    if (bookCache[id]) return bookCache[id];
    try {
      const r = await fetch(`books/${id}/book.json`);
      if (r.ok) {
        bookCache[id] = await r.json();
        return bookCache[id];
      }
    } catch {}
    if (window.__READ_IN_VO_DATA__ && window.__READ_IN_VO_DATA__.books[id]) {
      bookCache[id] = window.__READ_IN_VO_DATA__.books[id];
      return bookCache[id];
    }
    throw new Error('Book not found: ' + id);
  }

  // ---------------- LIBRARY VIEW ----------------
  function renderShelf() {
    const items = catalog.filter((b) => state.filter === 'all' || b.levelGroup === state.filter);
    shelfGrid.innerHTML = items.map((b) => {
      const pr = state.progress[b.id] || { chapterIndex: 0, maxVisited: 0, finished: false };
      const totalSteps = b.chaptersCount;
      const pct = pr.finished ? 100 : Math.min(95, Math.round((pr.maxVisited / totalSteps) * 100));
      const cta = pr.finished ? 'Relire la nouvelle' : pr.maxVisited > 0 ? `Reprendre (Ch. ${Math.min(pr.chapterIndex + 1, totalSteps)})` : 'Commencer la lecture';
      return `
        <article class="book-card">
          <div class="book-cover-wrap">
            <img src="${b.cover}" alt="Couverture de ${esc(b.title)}" loading="lazy">
            <div class="book-badges">
              <span class="book-tag">${esc(b.levelTag)}</span>
              <span class="book-tag book-tag-audio">${esc(b.audioBadge)}</span>
              ${pr.finished ? '<span class="book-tag book-tag-done">✓ Lu</span>' : ''}
            </div>
          </div>
          <div class="book-body">
            <div class="book-meta">${esc(b.genre)} · ${esc(b.readingTime)}</div>
            <h2 class="book-title">${esc(b.title)}</h2>
            <p class="book-author">${esc(b.author)} (${b.year}) · ${b.wordCount} mots</p>
            <p class="book-pitch">${esc(b.pitch)}</p>
            <div class="book-progress-row">
              <div class="book-progress-label">
                <span>${pr.finished ? 'Terminé !' : pr.maxVisited > 0 ? `Chapitre ${Math.min(pr.chapterIndex + 1, totalSteps)} / ${totalSteps}` : 'Nouveau'}</span>
                <span>${pct}%</span>
              </div>
              <div class="mini-bar"><div class="mini-bar-fill" style="width:${pct}%"></div></div>
            </div>
            <button class="book-open-btn" type="button" data-open-book="${b.id}">${cta}</button>
          </div>
        </article>`;
    }).join('');

    shelfGrid.querySelectorAll('[data-open-book]').forEach((btn) => {
      btn.addEventListener('click', () => openBook(btn.dataset.openBook));
    });
  }

  async function openBook(id) {
    currentBook = await loadBook(id);
    const pr = state.progress[id] || { chapterIndex: 0, maxVisited: 0, finished: false };
    currentIdx = pr.chapterIndex || 0;

    // Populate chapter selector
    chapterSelect.innerHTML = [
      ...currentBook.chapters.map((ch, i) => `<option value="${i}">Ch. ${ch.num} · ${esc(ch.title)}</option>`),
      `<option value="${currentBook.chapters.length}">★ Épilogue &amp; Pépites VO</option>`,
    ].join('');

    viewLib.hidden = true;
    viewReader.hidden = false;
    renderChapter(currentIdx);
  }

  function closeReader() {
    stopSyncLoop();
    audioEl.pause();
    audioDock.hidden = true;
    settingsPop.hidden = true;
    viewReader.hidden = true;
    viewLib.hidden = false;
    renderShelf();
    window.scrollTo(0, 0);
  }

  // ---------------- GLOSSARY INJECTION (CLICK-TO-REVEAL INLINE) ----------------
  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function glossifyInline(text, glossary, usedPhrases) {
    // Token-safe replacement: replace each target phrase at most once per paragraph
    let work = text;
    const tokens = [];
    const sorted = [...glossary].sort((a, b) => b[0].length - a[0].length);
    for (const [phrase, syn] of sorted) {
      if (usedPhrases && usedPhrases.has(phrase)) continue;
      const re = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const m = re.exec(work);
      if (m) {
        if (usedPhrases) usedPhrases.add(phrase);
        const idx = tokens.length;
        tokens.push({ word: m[0], syn });
        work = work.slice(0, m.index) + `\u0000GL${idx}\u0000` + work.slice(m.index + m[0].length);
      }
    }
    let html = esc(work);
    tokens.forEach((t, i) => {
      const markup = `<span class="gl-word" role="button" tabindex="0" data-word="${esc(t.word)}" data-syn="${esc(t.syn)}">${esc(t.word)}</span><span class="gl-syn">= ${esc(t.syn)}</span>`;
      html = html.replace(`\u0000GL${i}\u0000`, markup);
    });
    return html;
  }

  function renderParagraph(rawText, syncedSents, glossary) {
    const used = new Set();
    if (Array.isArray(syncedSents) && syncedSents.length) {
      const inner = syncedSents
        .map((s) => `<span class="sent" data-start="${s.start}" data-end="${s.end}">${glossifyInline(s.text, glossary, used)}</span>`)
        .join(' ');
      return `<p>${inner}</p>`;
    }
    return `<p>${glossifyInline(rawText, glossary, used)}</p>`;
  }

  function recordVocab(word, syn) {
    if (!currentBook) return;
    const exists = state.vocab.some((v) => v.word.toLowerCase() === word.toLowerCase());
    if (!exists) {
      state.vocab.unshift({ word, syn, bookTitle: currentBook.title });
      saveState();
      vocabBadge.textContent = String(state.vocab.length);
    }
  }

  // ---------------- RENDER CHAPTER OR EPILOGUE ----------------
  function renderChapter(idx) {
    stopSyncLoop();
    activeSentenceEl = null;
    sentenceEls = [];

    currentIdx = idx;
    chapterSelect.value = String(idx);

    const total = currentBook.chapters.length;
    const pr = state.progress[currentBook.id] || { chapterIndex: 0, maxVisited: 0, finished: false };
    pr.chapterIndex = idx;
    pr.maxVisited = Math.max(pr.maxVisited || 0, idx + 1);
    if (idx >= total) pr.finished = true;
    state.progress[currentBook.id] = pr;
    saveState();

    progressFill.style.width = `${Math.round(((idx + 1) / (total + 1)) * 100)}%`;
    window.scrollTo(0, 0);

    if (idx >= total) {
      audioEl.pause();
      audioDock.hidden = true;
      renderEpilogue();
      return;
    }

    const ch = currentBook.chapters[idx];
    const bodyHtml = ch.paragraphs
      .map((p, i) => renderParagraph(p, ch.syncedParagraphs && ch.syncedParagraphs[i], ch.glossary))
      .join('');
    const noteHtml = ch.noteParagraphs
      ? `<div class="story-note-box">${ch.noteParagraphs.map((p, i) => renderParagraph(p, ch.syncedNoteParagraphs && ch.syncedNoteParagraphs[i], ch.glossary)).join('')}</div>`
      : '';

    readerMain.innerHTML = `
      <div class="chapter-eyebrow">${esc(currentBook.title)} · Chapitre ${ch.num} sur ${total}</div>
      <h2 class="chapter-heading">${esc(ch.title)}</h2>
      <figure class="chapter-figure">
        <img src="${ch.image}" alt="Illustration du chapitre ${ch.num} : ${esc(ch.title)}">
      </figure>
      ${idx === 0 ? `<div class="reader-tip-strip"><strong>Astuce lecture :</strong> clique sur un mot souligné pour son synonyme en anglais simple, ou <strong>clique sur une phrase</strong> pour écouter la voix humaine exactement à cet endroit (surlignage synchronisé).</div>` : ''}
      <article class="story-paper${currentBook.isPoem ? ' poem' : ''}">${bodyHtml}${noteHtml}</article>

      <div class="safety-stack">
        <details class="safety-acc">
          <summary>Need a safety net? · Résumé express (FR) — optionnel</summary>
          <div class="acc-body">${esc(ch.safetyRecap)}</div>
        </details>
        <details class="safety-acc">
          <summary>Culture &amp; Contexte (${currentBook.year})</summary>
          <div class="acc-body">${esc(ch.cultureNote)}</div>
        </details>
      </div>

      <div id="challenge-mount"></div>

      <div class="next-chapter-card">
        <p class="next-cliff">${esc(ch.cliffhanger || 'Fin de la nouvelle ! Découvre tes cartes-pépites et tes prochaines lectures au CDI.')}</p>
        <button id="btn-next-step" class="next-btn" type="button">
          ${idx < total - 1 ? `Ouvrir le Chapitre ${ch.num + 1} →` : `Ouvrir l'Épilogue &amp; les Pépites VO →`}
        </button>
      </div>
    `;

    // Bind click-to-reveal inline English synonyms (stopPropagation so it never jumps audio)
    readerMain.querySelectorAll('.gl-word').forEach((el) => {
      const toggle = (e) => {
        if (e) e.stopPropagation();
        if (!state.hints) return;
        const nowOpen = el.classList.toggle('open');
        if (nowOpen) recordVocab(el.dataset.word, el.dataset.syn);
      };
      el.addEventListener('click', toggle);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); }
      });
    });

    // Bind click-any-sentence to jump audio directly to that sentence
    sentenceEls = [...readerMain.querySelectorAll('.sent')];
    sentenceEls.forEach((sentEl) => {
      sentEl.addEventListener('click', (e) => {
        if (e.target.closest('.gl-word, .gl-syn')) return;
        if (window.getSelection && window.getSelection().toString().trim()) return;
        const start = Number(sentEl.dataset.start);
        if (!Number.isFinite(start)) return;
        jumpToTime(start, true);
      });
    });

    // Mount transition challenge if present
    if (ch.challenge) mountChallenge($('#challenge-mount'), ch.challenge);

    $('#btn-next-step').addEventListener('click', () => renderChapter(idx + 1));

    // Setup Sticky Audio Dock with full-memory Blob preloading (zero skipping)
    if (ch.audio) {
      audBadge.textContent = currentBook.audioBadge;
      audioDock.hidden = false;
      loadChapterAudio(ch.audio, ch.audioDuration);
    } else {
      audioEl.pause();
      audioDock.hidden = true;
    }
  }

  // ---------------- TACTILE TRANSITION CHALLENGES ----------------
  function mountChallenge(mount, chg) {
    if (chg.type === 'fill') {
      let selectedWord = null;
      const slots = chg.items.map(() => '');
      const render = () => {
        mount.innerHTML = `
          <div class="challenge-card">
            <div class="challenge-kicker">Pause-transition (1 min)</div>
            <h3>${esc(chg.title)}</h3>
            <p class="challenge-prompt">${esc(chg.prompt)}</p>
            <div class="word-bank">
              ${chg.words.map((w) => {
                const used = slots.includes(w);
                const sel = selectedWord === w;
                return `<button type="button" class="bank-chip ${sel ? 'selected' : ''} ${used ? 'used' : ''}" data-chip="${esc(w)}">${esc(w)}</button>`;
              }).join('')}
            </div>
            <div class="fill-list">
              ${chg.items.map((it, i) => `
                <div class="fill-line">
                  ${esc(it.before)}<button type="button" class="fill-slot ${slots[i] ? 'filled' : ''}" data-slot="${i}">${slots[i] ? esc(slots[i]) : '………'}</button>${esc(it.after)}
                  <span class="fill-hint">(${esc(it.hint)})</span>
                </div>`).join('')}
            </div>
            <div class="challenge-actions">
              <button type="button" class="btn-check" id="chg-check">Vérifier</button>
              <button type="button" class="btn-reset" id="chg-reset">Effacer</button>
              <span class="challenge-feedback" id="chg-fb"></span>
            </div>
          </div>`;

        mount.querySelectorAll('[data-chip]').forEach((b) => {
          b.addEventListener('click', () => {
            const w = b.dataset.chip;
            selectedWord = selectedWord === w ? null : w;
            render();
          });
        });
        mount.querySelectorAll('[data-slot]').forEach((b) => {
          b.addEventListener('click', () => {
            const idx = Number(b.dataset.slot);
            if (selectedWord) {
              // Remove selectedWord from any other slot first
              const prev = slots.indexOf(selectedWord);
              if (prev !== -1) slots[prev] = '';
              slots[idx] = selectedWord;
              selectedWord = null;
            } else if (slots[idx]) {
              slots[idx] = '';
            }
            render();
          });
        });
        mount.querySelector('#chg-reset').addEventListener('click', () => {
          slots.fill(''); selectedWord = null; render();
        });
        mount.querySelector('#chg-check').addEventListener('click', () => {
          let good = 0;
          mount.querySelectorAll('[data-slot]').forEach((b) => {
            const idx = Number(b.dataset.slot);
            b.classList.remove('ok', 'ko');
            if (slots[idx] === chg.items[idx].answer) { b.classList.add('ok'); good++; }
            else { b.classList.add('ko'); }
          });
          mount.querySelector('#chg-fb').textContent =
            good === chg.items.length ? `✓ ${good}/${chg.items.length} — Parfait !` : `${good}/${chg.items.length} — Clique sur un blanc rouge pour corriger.`;
        });
      };
      render();
    } else if (chg.type === 'quiz') {
      mount.innerHTML = `
        <div class="challenge-card">
          <div class="challenge-kicker">Pause-transition (1 min)</div>
          <h3>${esc(chg.title)}</h3>
          ${chg.questions.map((q, qi) => `
            <div class="quiz-block" data-qi="${qi}">
              <div class="quiz-q">${qi + 1}. ${esc(q.q)}</div>
              <div class="quiz-opts">
                ${q.options.map((opt, oi) => `<button type="button" class="quiz-opt" data-qi="${qi}" data-oi="${oi}">${esc(opt)}</button>`).join('')}
              </div>
            </div>`).join('')}
          <div class="challenge-feedback" id="quiz-fb"></div>
        </div>`;
      const scores = new Map();
      mount.querySelectorAll('.quiz-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          const qi = Number(btn.dataset.qi), oi = Number(btn.dataset.oi);
          const correct = chg.questions[qi].correct;
          const block = mount.querySelector(`.quiz-block[data-qi="${qi}"]`);
          block.querySelectorAll('.quiz-opt').forEach((b) => b.classList.remove('picked-ok', 'picked-ko'));
          if (oi === correct) { btn.classList.add('picked-ok'); scores.set(qi, 1); }
          else { btn.classList.add('picked-ko'); scores.set(qi, 0); }
          if (scores.size === chg.questions.length) {
            const sum = [...scores.values()].reduce((a, b) => a + b, 0);
            mount.querySelector('#quiz-fb').textContent = sum === chg.questions.length
              ? `✓ ${sum}/${chg.questions.length} — Tout bon, cap sur le chapitre suivant !`
              : `${sum}/${chg.questions.length} — Réessaie les réponses en rouge !`;
          }
        });
      });
    } else if (chg.type === 'spot') {
      const tokens = chg.text.split(/(\s+)/).map((tok) => {
        const m = /^(\*?)([A-Za-z’'-]+)(\*?)([.,!?:;”"]*)$/.exec(tok);
        if (!m) return { raw: tok, clickable: false };
        const isTarget = m[1] === '*' && m[3] === '*';
        return { word: m[2], punct: m[4], isTarget, clickable: true };
      });
      mount.innerHTML = `
        <div class="challenge-card">
          <div class="challenge-kicker">Pause-transition (1 min)</div>
          <h3>${esc(chg.title)}</h3>
          <p class="challenge-prompt">${esc(chg.prompt)}</p>
          <div class="spot-box">
            ${tokens.map((t, i) => t.clickable
              ? `<span class="spot-tok" data-ti="${i}">${esc(t.word)}</span>${esc(t.punct)}`
              : esc(t.raw)).join('')}
          </div>
          <div class="challenge-actions">
            <button type="button" class="btn-check" id="spot-check">Vérifier</button>
            <button type="button" class="btn-reset" id="spot-reset">Effacer</button>
            <span class="challenge-feedback" id="spot-fb"></span>
          </div>
        </div>`;
      const picked = new Set();
      mount.querySelectorAll('.spot-tok').forEach((el) => {
        el.addEventListener('click', () => {
          const i = Number(el.dataset.ti);
          el.classList.remove('ok', 'ko', 'miss');
          if (picked.has(i)) { picked.delete(i); el.classList.remove('sel'); }
          else { picked.add(i); el.classList.add('sel'); }
        });
      });
      mount.querySelector('#spot-reset').addEventListener('click', () => {
        picked.clear();
        mount.querySelectorAll('.spot-tok').forEach((el) => el.classList.remove('sel', 'ok', 'ko', 'miss'));
        mount.querySelector('#spot-fb').textContent = '';
      });
      mount.querySelector('#spot-check').addEventListener('click', () => {
        const totalTargets = tokens.filter((t) => t.isTarget).length;
        let found = 0, wrong = 0;
        mount.querySelectorAll('.spot-tok').forEach((el) => {
          const i = Number(el.dataset.ti);
          const t = tokens[i];
          el.classList.remove('sel', 'ok', 'ko', 'miss');
          if (picked.has(i) && t.isTarget) { el.classList.add('ok'); found++; }
          else if (picked.has(i) && !t.isTarget) { el.classList.add('ko'); wrong++; }
          else if (!picked.has(i) && t.isTarget) { el.classList.add('miss'); }
        });
        mount.querySelector('#spot-fb').textContent =
          found === totalTargets && wrong === 0
            ? `✓ ${found}/${totalTargets} indices repérés !`
            : `${found}/${totalTargets} indices trouvés (${wrong} erreur${wrong > 1 ? 's' : ''}). Les mots encadrés en pointillés étaient aussi des indices !`;
      });
    }
  }

  // ---------------- EPILOGUE VIEW ----------------
  function renderEpilogue() {
    readerMain.innerHTML = `
      <div class="chapter-eyebrow">Bravo ! Nouvelle terminée (${currentBook.wordCount} mots en VO)</div>
      <h2 class="chapter-heading">Pépites de ${esc(currentBook.author)} &amp; Suite au CDI</h2>
      <p class="challenge-prompt">Clique sur chaque carte pour la retourner et fixer les meilleures expressions du livre :</p>

      <div class="flip-grid">
        ${currentBook.cards.map((c) => `
          <div class="flip-card" role="button" tabindex="0" aria-label="Retourner la carte ${esc(c.word)}">
            <div class="flip-inner">
              <div class="flip-face flip-front">
                <div class="flip-word">${esc(c.word)}</div>
                <div class="flip-quote">${esc(c.quote)}</div>
                <div class="flip-tap">Toucher pour retourner</div>
              </div>
              <div class="flip-face flip-back">
                <div class="flip-syn">${esc(c.syn)}</div>
                <div class="flip-fr">${esc(c.fr)}</div>
              </div>
            </div>
          </div>`).join('')}
      </div>

      <div class="cdi-picks-card">
        <h3>Envie de continuer sur un vrai livre papier au CDI ?</h3>
        ${currentBook.cdiPicks.map((p) => `
          <div class="cdi-pick-item">
            <div class="cdi-pick-title"><em>${esc(p.title)}</em> — ${esc(p.author)} <span class="cdi-pick-lvl">${esc(p.level)}</span></div>
            <p class="cdi-pick-why">${esc(p.why)}</p>
          </div>`).join('')}
        <p style="margin:14px 0 0;font-size:0.78rem;color:var(--ink-soft)">${esc(currentBook.credits)}</p>
      </div>

      <div class="next-chapter-card">
        <p class="next-cliff">Ta lecture est enregistrée sur ton appareil. Prêt pour une autre nouvelle de l'étagère ?</p>
        <button id="btn-back-shelf-end" class="next-btn" type="button">← Retour à la bibliothèque</button>
      </div>
    `;

    readerMain.querySelectorAll('.flip-card').forEach((card) => {
      const flip = () => card.classList.toggle('flipped');
      card.addEventListener('click', flip);
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
    });
    $('#btn-back-shelf-end').addEventListener('click', closeReader);
  }

  // ---------------- AUDIO DOCK, BLOB PRELOADER & FOLLOW-ALONG SYNC ----------------
  const speeds = [1, 1.15, 0.85];
  let speedIdx = 0;

  function fmtTime(sec) {
    if (!Number.isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function findSentenceAt(t) {
    if (!sentenceEls.length) return null;
    for (let i = 0; i < sentenceEls.length; i++) {
      const s = Number(sentenceEls[i].dataset.start);
      const e = Number(sentenceEls[i].dataset.end);
      if (t >= s && t < e) return sentenceEls[i];
    }
    const last = sentenceEls[sentenceEls.length - 1];
    if (t >= Number(last.dataset.start)) return last;
    return sentenceEls[0];
  }

  function updateActiveSentence(forceScroll = false) {
    if (!sentenceEls.length) return;
    if (audioEl.paused && audioEl.currentTime < 0.05) {
      if (activeSentenceEl) {
        activeSentenceEl.classList.remove('sent-active');
        activeSentenceEl = null;
      }
      return;
    }
    const target = findSentenceAt(audioEl.currentTime);
    if (target !== activeSentenceEl) {
      if (activeSentenceEl) activeSentenceEl.classList.remove('sent-active');
      activeSentenceEl = target;
      if (activeSentenceEl) {
        activeSentenceEl.classList.add('sent-active');
        if (state.follow || forceScroll) {
          const rect = activeSentenceEl.getBoundingClientRect();
          const vh = window.innerHeight || 800;
          if (rect.top < vh * 0.2 || rect.bottom > vh * 0.72) {
            activeSentenceEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }
      }
    }
  }

  function startSyncLoop() {
    if (syncRafId !== null) return;
    const tick = () => {
      updateActiveSentence(false);
      if (!audioEl.paused && !audioEl.ended) {
        syncRafId = requestAnimationFrame(tick);
      } else {
        syncRafId = null;
      }
    };
    syncRafId = requestAnimationFrame(tick);
  }

  function stopSyncLoop() {
    if (syncRafId !== null) {
      cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
  }

  function waitMetadata(el) {
    if (el.readyState >= 1) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        el.removeEventListener('loadedmetadata', done);
        el.removeEventListener('error', done);
        resolve();
      };
      el.addEventListener('loadedmetadata', done, { once: true });
      el.addEventListener('error', done, { once: true });
    });
  }

  function loadChapterAudio(url, expectedDuration) {
    const token = ++audioLoadToken;
    stopSyncLoop();
    audioEl.pause();
    audPlay.textContent = '▶';
    audSeek.value = 0;
    audTime.textContent = expectedDuration ? `0:00 / ${fmtTime(expectedDuration)}` : 'Chargement…';

    const attachSrc = (src) => {
      if (token !== audioLoadToken) return;
      audioEl.src = src;
      audioEl.playbackRate = speeds[speedIdx];
      audioEl.load();
    };

    if (audioBlobUrlCache.has(url)) {
      attachSrc(audioBlobUrlCache.get(url));
      audioLoadingPromise = waitMetadata(audioEl);
      return;
    }

    // Fetch full chapter MP3 once into memory as a Blob -> zero Range/network stutter!
    audioLoadingPromise = (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        audioBlobUrlCache.set(url, blobUrl);
        attachSrc(blobUrl);
        await waitMetadata(audioEl);
      } catch {
        attachSrc(url);
        await waitMetadata(audioEl);
      }
    })();
  }

  async function jumpToTime(sec, autoPlay) {
    const token = audioLoadToken;
    if (audioLoadingPromise) await audioLoadingPromise;
    if (token !== audioLoadToken) return;
    if (Number.isFinite(audioEl.duration)) {
      audioEl.currentTime = Math.max(0, Math.min(sec, Math.max(0, audioEl.duration - 0.05)));
    } else {
      audioEl.currentTime = Math.max(0, sec);
    }
    audioEl.playbackRate = speeds[speedIdx];
    updateActiveSentence(true);
    if (autoPlay && audioEl.paused) {
      audioEl.play().catch(() => {});
    }
  }

  audPlay.addEventListener('click', async () => {
    const token = audioLoadToken;
    if (audioLoadingPromise) await audioLoadingPromise;
    if (token !== audioLoadToken) return;
    if (audioEl.paused) {
      audioEl.playbackRate = speeds[speedIdx];
      audioEl.play().catch(() => {});
    } else {
      audioEl.pause();
    }
  });
  audBack10.addEventListener('click', () => {
    audioEl.currentTime = Math.max(0, audioEl.currentTime - 10);
    updateActiveSentence(false);
  });
  audSpeed.addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % speeds.length;
    audioEl.playbackRate = speeds[speedIdx];
    audSpeed.textContent = `${speeds[speedIdx]}×`;
  });
  if (audFollow) {
    audFollow.addEventListener('click', () => {
      state.follow = !state.follow;
      saveState();
      applySettings();
      if (state.follow && activeSentenceEl) {
        activeSentenceEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }
  audSeek.addEventListener('input', () => {
    if (audioEl.duration) {
      audioEl.currentTime = (Number(audSeek.value) / 100) * audioEl.duration;
      updateActiveSentence(false);
    }
  });
  audioEl.addEventListener('play', () => {
    audPlay.textContent = '❚❚';
    updateActiveSentence(false);
    startSyncLoop();
  });
  audioEl.addEventListener('pause', () => {
    audPlay.textContent = '▶';
    stopSyncLoop();
  });
  audioEl.addEventListener('ended', () => {
    audPlay.textContent = '▶';
    stopSyncLoop();
  });
  audioEl.addEventListener('seeked', () => {
    updateActiveSentence(false);
  });
  audioEl.addEventListener('loadedmetadata', () => {
    audTime.textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(audioEl.duration)}`;
  });
  audioEl.addEventListener('timeupdate', () => {
    if (audioEl.duration) {
      audSeek.value = String((audioEl.currentTime / audioEl.duration) * 100);
      audTime.textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(audioEl.duration)}`;
    }
    updateActiveSentence(false);
  });

  // ---------------- SETTINGS & VOCAB MODAL ----------------
  $('#btn-back-lib').addEventListener('click', closeReader);
  chapterSelect.addEventListener('change', () => renderChapter(Number(chapterSelect.value)));

  btnSettings.addEventListener('click', () => {
    const open = settingsPop.hidden;
    settingsPop.hidden = !open;
    btnSettings.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!settingsPop.hidden && !settingsPop.contains(e.target) && e.target !== btnSettings) {
      settingsPop.hidden = true;
      btnSettings.setAttribute('aria-expanded', 'false');
    }
  });
  document.querySelectorAll('.theme-swatch').forEach((b) => {
    b.addEventListener('click', () => { state.theme = b.dataset.setTheme; saveState(); applySettings(); });
  });
  $('#btn-font-dec').addEventListener('click', () => {
    state.scale = Math.max(0.85, Math.round((state.scale - 0.1) * 100) / 100);
    saveState(); applySettings();
  });
  $('#btn-font-inc').addEventListener('click', () => {
    state.scale = Math.min(1.45, Math.round((state.scale + 0.1) * 100) / 100);
    saveState(); applySettings();
  });
  $('#toggle-dys').addEventListener('change', (e) => { state.dys = e.target.checked; saveState(); applySettings(); });
  $('#toggle-hints').addEventListener('change', (e) => { state.hints = e.target.checked; saveState(); applySettings(); });

  // Filters
  document.querySelectorAll('.filter-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.filter = b.dataset.filter;
      document.querySelectorAll('.filter-btn').forEach((x) => {
        x.classList.toggle('active', x === b);
        x.setAttribute('aria-selected', String(x === b));
      });
      renderShelf();
    });
  });

  // Vocab modal
  $('#btn-vocab-drawer').addEventListener('click', () => {
    vocabList.innerHTML = state.vocab.length
      ? state.vocab.map((v) => `
          <div class="vocab-item">
            <div><span class="vocab-en">${esc(v.word)}</span> <span style="font-size:0.76rem;color:var(--ink-soft)">· ${esc(v.bookTitle)}</span></div>
            <div class="vocab-syn">= ${esc(v.syn)}</div>
          </div>`).join('')
      : '<p style="color:var(--ink-soft);font-size:0.9rem">Tu n\'as encore cliqué sur aucun mot. Ouvre un livre et clique sur un mot souligné pour l\'ajouter ici !</p>';
    vocabModal.hidden = false;
  });
  $('#btn-close-vocab').addEventListener('click', () => { vocabModal.hidden = true; });
  vocabModal.addEventListener('click', (e) => { if (e.target === vocabModal) vocabModal.hidden = true; });

  // ---------------- PWA INSTALL BUTTON & IOS GUIDE ----------------
  const btnInstall = $('#btn-install-app');
  const installModal = $('#install-modal');
  const installGuideBody = $('#install-guide-body');
  let deferredInstallPrompt = null;

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  const isIOS = () =>
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function renderInstallGuide() {
    const ios = isIOS();
    const iosCard = `
      <div class="install-card${ios ? ' highlight' : ''}">
        <h3>Sur iPhone ou iPad (Safari)</h3>
        <ol class="install-steps">
          <li>Ouvre ce lien dans <strong>Safari</strong> (le navigateur avec la boussole).</li>
          <li>Appuie sur le bouton <strong>Partager</strong> <span class="install-badge">⬆</span> en bas (ou en haut) de l'écran.</li>
          <li>Fais défiler et choisis <strong>« Sur l'écran d'accueil »</strong> <span class="install-badge">＋</span>.</li>
          <li>Appuie sur <strong>Ajouter</strong> en haut à droite.</li>
        </ol>
      </div>`;
    const otherCard = `
      <div class="install-card${!ios ? ' highlight' : ''}">
        <h3>Sur Android, Chromebook ou PC (Chrome / Edge)</h3>
        <ol class="install-steps">
          <li>Ouvre le menu du navigateur <span class="install-badge">⋮</span> (ou l'icône d'installation dans la barre d'adresse).</li>
          <li>Choisis <strong>« Installer l'application »</strong> ou <strong>« Ajouter à l'écran d'accueil »</strong>.</li>
          <li>Confirme en appuyant sur <strong>Installer</strong>.</li>
        </ol>
      </div>`;
    installGuideBody.innerHTML = ios ? iosCard + otherCard : otherCard + iosCard;
  }

  if (btnInstall && !isStandalone()) {
    btnInstall.hidden = false;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      btnInstall.hidden = false;
    });

    btnInstall.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice.catch(() => null);
        deferredInstallPrompt = null;
        if (choice && choice.outcome === 'accepted') {
          btnInstall.hidden = true;
        }
        return;
      }
      renderInstallGuide();
      installModal.hidden = false;
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      btnInstall.hidden = true;
      installModal.hidden = true;
    });
  }

  $('#btn-close-install').addEventListener('click', () => { installModal.hidden = true; });
  installModal.addEventListener('click', (e) => { if (e.target === installModal) installModal.hidden = true; });

  // ---------------- BOOT & SERVICE WORKER ----------------
  async function init() {
    applySettings();
    await loadCatalog();
    renderShelf();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }
  init();
})();
