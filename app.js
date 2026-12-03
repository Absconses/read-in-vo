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
    glossMode: 'vo', // 'vo' (simple original-language gloss) | 'fr' (French translation)
    langFilter: 'all', // 'all' | 'en' | 'es' | 'de'
    filter: 'all',
    progress: {},   // { [bookId]: { chapterIndex: 0, maxVisited: 0, finished: false } }
    vocab: [],      // [{ word, syn, fr, bookTitle, lang }]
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

  // Audio preloading & follow-along sync state (MP3 + Web Speech API TTS)
  const audioBlobUrlCache = new Map();
  let audioLoadToken = 0;
  let audioLoadingPromise = null;
  let audioSegStart = 0;
  let audioSegEnd = null;
  let currentAudioUrl = null;
  let sentenceEls = [];
  let activeSentenceEl = null;
  let syncRafId = null;

  let ttsMode = false;
  let ttsPlaying = false;
  let ttsIndex = 0;
  let ttsSpeakToken = 0;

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

  // ---------------- GLOSS MODE HELPERS ----------------
  function formatGlossText(mode, syn, fr) {
    if (mode === 'fr') return `→ ${fr || syn}`;
    return `= ${syn}`;
  }

  function refreshVisibleGlosses() {
    if (!readerMain) return;
    readerMain.querySelectorAll('.gl-word').forEach((el) => {
      const synEl = el.nextElementSibling;
      if (!synEl || !synEl.classList.contains('gl-syn')) return;
      synEl.dataset.mode = state.glossMode;
      synEl.textContent = formatGlossText(state.glossMode, el.dataset.syn, el.dataset.fr);
    });
  }

  // ---------------- APPLY COMFORT SETTINGS ----------------
  function applySettings() {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.documentElement.setAttribute('data-dys', String(!!state.dys));
    document.documentElement.setAttribute('data-hints', String(!!state.hints));
    document.documentElement.setAttribute('data-gloss-mode', state.glossMode || 'vo');
    document.documentElement.style.setProperty('--reader-scale', String(state.scale));
    $('#font-size-readout').textContent = `${Math.round(state.scale * 100)}%`;
    $('#toggle-dys').checked = !!state.dys;
    $('#toggle-hints').checked = !!state.hints;
    document.querySelectorAll('.theme-swatch').forEach((b) => {
      b.classList.toggle('active', b.dataset.setTheme === state.theme);
    });
    document.querySelectorAll('[data-gloss-mode]').forEach((b) => {
      const active = b.dataset.glossMode === state.glossMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('.lang-filter-btn').forEach((b) => {
      const active = b.dataset.langFilter === state.langFilter;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.filter-btn').forEach((b) => {
      const active = b.dataset.filter === state.filter;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    if (audFollow) {
      audFollow.classList.toggle('active', !!state.follow);
      audFollow.setAttribute('aria-pressed', String(!!state.follow));
    }
    vocabBadge.textContent = String(state.vocab.length);
    refreshVisibleGlosses();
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
    const items = catalog.filter((b) => {
      const langOk = state.langFilter === 'all' || (b.lang || 'en') === state.langFilter;
      const lvlOk = state.filter === 'all' || b.levelGroup === state.filter;
      return langOk && lvlOk;
    });

    if (!items.length) {
      shelfGrid.innerHTML = `
        <div class="empty-shelf">
          <p>Aucun livre ne correspond à cette combinaison langue + niveau pour le moment.</p>
          <button type="button" class="btn-check" id="btn-reset-filters">Afficher tous les livres</button>
        </div>`;
      $('#btn-reset-filters').addEventListener('click', () => {
        state.langFilter = 'all';
        state.filter = 'all';
        saveState();
        applySettings();
        renderShelf();
      });
      return;
    }

    shelfGrid.innerHTML = items.map((b) => {
      const pr = state.progress[b.id] || { chapterIndex: 0, maxVisited: 0, finished: false };
      const totalSteps = b.chaptersCount;
      const pct = pr.finished ? 100 : Math.min(95, Math.round((pr.maxVisited / totalSteps) * 100));
      const cta = pr.finished ? 'Relire le texte' : pr.maxVisited > 0 ? `Reprendre (Ch. ${Math.min(pr.chapterIndex + 1, totalSteps)})` : 'Commencer la lecture';
      const langCode = (b.lang || 'en').toUpperCase();
      const langLabel = b.langLabel || 'Anglais';
      return `
        <article class="book-card">
          <div class="book-cover-wrap">
            <img src="${b.cover}" alt="Couverture de ${esc(b.title)}" loading="lazy">
            <div class="book-badges">
              <span class="book-tag book-tag-lang">${esc(langCode)} · ${esc(langLabel)}</span>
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
    stopTts();
    audioEl.pause();
    audioDock.hidden = true;
    settingsPop.hidden = true;
    btnSettings.setAttribute('aria-expanded', 'false');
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
    for (const entry of sorted) {
      const phrase = entry[0];
      const syn = entry[1];
      const fr = entry[2] || syn;
      if (usedPhrases && usedPhrases.has(phrase)) continue;
      const re = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const m = re.exec(work);
      if (m) {
        if (usedPhrases) usedPhrases.add(phrase);
        const idx = tokens.length;
        tokens.push({ word: m[0], syn, fr });
        work = work.slice(0, m.index) + `\u0000GL${idx}\u0000` + work.slice(m.index + m[0].length);
      }
    }
    let html = esc(work);
    const mode = state.glossMode || 'vo';
    tokens.forEach((t, i) => {
      const label = formatGlossText(mode, t.syn, t.fr);
      const markup = `<span class="gl-word" role="button" tabindex="0" data-word="${esc(t.word)}" data-syn="${esc(t.syn)}" data-fr="${esc(t.fr)}">${esc(t.word)}</span><span class="gl-syn" role="button" tabindex="0" data-mode="${esc(mode)}" title="Cliquer pour basculer VO simple / Français">${esc(label)}</span>`;
      html = html.replace(`\u0000GL${i}\u0000`, markup);
    });
    return html;
  }

  function renderParagraph(rawText, syncedSents, glossary, ttsSents, ttsCounter) {
    const used = new Set();
    if (Array.isArray(syncedSents) && syncedSents.length) {
      const firstStart = syncedSents[0].start;
      const playBtn = Number.isFinite(Number(firstStart))
        ? `<button type="button" class="para-play-btn" data-play-start="${firstStart}" aria-label="Écouter à partir de ce paragraphe" title="Écouter à partir de ce paragraphe">▶</button>`
        : '';
      const inner = syncedSents
        .map((s) => `<span class="sent" data-start="${s.start}" data-end="${s.end}">${glossifyInline(s.text, glossary, used)}</span>`)
        .join(' ');
      return `<p>${playBtn}${inner}</p>`;
    }
    if (Array.isArray(ttsSents) && ttsSents.length) {
      const firstIdx = ttsCounter.idx;
      const playBtn = `<button type="button" class="para-play-btn" data-play-sent-idx="${firstIdx}" aria-label="Écouter à partir de ce paragraphe" title="Écouter à partir de ce paragraphe">▶</button>`;
      const inner = ttsSents
        .map((sText) => `<span class="sent" data-sent-idx="${ttsCounter.idx++}">${glossifyInline(sText, glossary, used)}</span>`)
        .join(' ');
      return `<p>${playBtn}${inner}</p>`;
    }
    return `<p>${glossifyInline(rawText, glossary, used)}</p>`;
  }

  function recordVocab(word, syn, fr) {
    if (!currentBook) return;
    const lang = currentBook.lang || 'en';
    const frVal = fr || syn;
    const existing = state.vocab.find(
      (v) => v.word.toLowerCase() === word.toLowerCase() && (v.lang || 'en') === lang
    );
    if (!existing) {
      state.vocab.unshift({ word, syn, fr: frVal, bookTitle: currentBook.title, lang });
      saveState();
      vocabBadge.textContent = String(state.vocab.length);
    } else if (!existing.fr && frVal) {
      existing.fr = frVal;
      saveState();
    }
  }

  // ---------------- RENDER CHAPTER OR EPILOGUE ----------------
  function renderChapter(idx) {
    stopSyncLoop();
    stopTts();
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
    const ttsCounter = { idx: 0 };
    const bodyHtml = ch.paragraphs
      .map((p, i) => renderParagraph(
        p,
        ch.syncedParagraphs && ch.syncedParagraphs[i],
        ch.glossary,
        ch.sentences && ch.sentences[i],
        ttsCounter
      ))
      .join('');
    const noteHtml = ch.noteParagraphs
      ? `<div class="story-note-box">${ch.noteParagraphs.map((p, i) => renderParagraph(p, ch.syncedNoteParagraphs && ch.syncedNoteParagraphs[i], ch.glossary)).join('')}</div>`
      : '';

    const lang = currentBook.lang || 'en';
    const langSimpleName = lang === 'es' ? 'espagnol' : lang === 'de' ? 'allemand' : 'anglais';
    const safetyPrompt = lang === 'es'
      ? '¿Necesitas ayuda? · Résumé express (FR) — optionnel'
      : lang === 'de'
        ? 'Brauchst du Hilfe? · Résumé express (FR) — optionnel'
        : 'Need a safety net? · Résumé express (FR) — optionnel';
    const audioDesc = ch.audio ? 'la voix humaine exactement à cet endroit' : 'la lecture audio à partir de cette phrase';

    readerMain.innerHTML = `
      <div class="chapter-eyebrow">${esc(currentBook.title)} · Chapitre ${ch.num} sur ${total}</div>
      <h2 class="chapter-heading">${esc(ch.title)}</h2>
      <figure class="chapter-figure">
        <img src="${ch.image}" alt="Illustration du chapitre ${ch.num} : ${esc(ch.title)}">
      </figure>
      ${idx === 0 ? `<div class="reader-tip-strip"><strong>Astuce lecture :</strong> clique sur un mot souligné pour son aide (<strong>VO</strong> en ${langSimpleName} simple ou <strong>FR</strong> en français, réglable en haut ou en cliquant sur la bulle), et clique sur <strong>▶</strong> au début d'un paragraphe (ou <strong>double-clique</strong> sur une phrase) pour lancer ${audioDesc}.</div>` : ''}
      <article class="story-paper${currentBook.isPoem ? ' poem' : ''}">${bodyHtml}${noteHtml}</article>

      <div class="safety-stack">
        <details class="safety-acc">
          <summary>${safetyPrompt}</summary>
          <div class="acc-body">${esc(ch.safetyRecap)}</div>
        </details>
        <details class="safety-acc">
          <summary>Culture &amp; Contexte (${currentBook.year})</summary>
          <div class="acc-body">${esc(ch.cultureNote)}</div>
        </details>
      </div>

      <div id="challenge-mount"></div>

      <div class="next-chapter-card">
        <p class="next-cliff">${esc(ch.cliffhanger || 'Fin de la lecture ! Découvre tes cartes-pépites et tes prochaines lectures au CDI.')}</p>
        <button id="btn-next-step" class="next-btn" type="button">
          ${idx < total - 1 ? `Ouvrir le Chapitre ${ch.num + 1} →` : `Ouvrir l'Épilogue &amp; les Pépites VO →`}
        </button>
      </div>
    `;

    // Bind click-to-reveal inline glosses (single click is strictly for vocabulary)
    readerMain.querySelectorAll('.gl-word').forEach((el) => {
      const toggle = (e) => {
        if (e) e.stopPropagation();
        if (!state.hints) return;
        const nowOpen = el.classList.toggle('open');
        if (nowOpen) {
          const synEl = el.nextElementSibling;
          if (synEl && synEl.classList.contains('gl-syn')) {
            synEl.dataset.mode = state.glossMode;
            synEl.textContent = formatGlossText(state.glossMode, el.dataset.syn, el.dataset.fr);
          }
          recordVocab(el.dataset.word, el.dataset.syn, el.dataset.fr);
        }
      };
      el.addEventListener('click', toggle);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); }
      });

      const synEl = el.nextElementSibling;
      if (synEl && synEl.classList.contains('gl-syn')) {
        const flipPill = (e) => {
          if (e) e.stopPropagation();
          const nextMode = synEl.dataset.mode === 'fr' ? 'vo' : 'fr';
          synEl.dataset.mode = nextMode;
          synEl.textContent = formatGlossText(nextMode, el.dataset.syn, el.dataset.fr);
        };
        synEl.addEventListener('click', flipPill);
        synEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flipPill(e); }
        });
      }
    });

    // Bind discrete paragraph play buttons (1 click starts audio cleanly without touching vocab)
    readerMain.querySelectorAll('.para-play-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ttsMode) {
          const sentIdx = Number(btn.dataset.playSentIdx);
          if (Number.isFinite(sentIdx)) jumpToTtsSentence(sentIdx, true);
          return;
        }
        const start = Number(btn.dataset.playStart);
        if (Number.isFinite(start)) jumpToTime(start, true);
      });
    });

    // Bind double-click on a sentence to jump audio to that exact sentence (single click never triggers audio)
    sentenceEls = [...readerMain.querySelectorAll('.sent')];
    sentenceEls.forEach((sentEl) => {
      sentEl.addEventListener('dblclick', (e) => {
        if (e.target.closest('.gl-word, .gl-syn, .para-play-btn')) return;
        if (ttsMode) {
          const sentIdx = Number(sentEl.dataset.sentIdx);
          if (Number.isFinite(sentIdx)) jumpToTtsSentence(sentIdx, true);
          return;
        }
        const start = Number(sentEl.dataset.start);
        if (!Number.isFinite(start)) return;
        jumpToTime(start, true);
      });
    });

    // Mount transition challenge if present
    if (ch.challenge) mountChallenge($('#challenge-mount'), ch.challenge);

    $('#btn-next-step').addEventListener('click', () => renderChapter(idx + 1));

    // Setup Sticky Audio Dock: MP3 Blob preload OR built-in Web Speech API TTS
    if (ch.audio) {
      ttsMode = false;
      audBadge.textContent = currentBook.audioBadge;
      audSeek.min = '0';
      audSeek.max = '100';
      audSeek.step = '0.1';
      audioDock.hidden = false;
      loadChapterAudio(
        ch.audio,
        ch.audioDuration,
        Number.isFinite(ch.audioStart) ? ch.audioStart : 0,
        Number.isFinite(ch.audioEnd) ? ch.audioEnd : null
      );
    } else if (currentBook.ttsLang && sentenceEls.length && 'speechSynthesis' in window) {
      audioEl.pause();
      audioLoadToken++;
      initTtsChapter();
    } else {
      ttsMode = false;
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
              ? `✓ ${sum}/${chg.questions.length} — Tout bon, cap sur la suite !`
              : `${sum}/${chg.questions.length} — Réessaie les réponses en rouge !`;
          }
        });
      });
    } else if (chg.type === 'spot') {
      const tokens = chg.text.split(/(\s+)/).map((tok) => {
        const m = /^([«„“¡¿"'(]*)(\*?)([\p{L}’'-]+)(\*?)([.,!?:;”"»')]*)$/u.exec(tok);
        if (!m) return { raw: tok, clickable: false };
        const isTarget = m[2] === '*' && m[4] === '*';
        return { lead: m[1], word: m[3], punct: m[5], isTarget, clickable: true };
      });
      mount.innerHTML = `
        <div class="challenge-card">
          <div class="challenge-kicker">Pause-transition (1 min)</div>
          <h3>${esc(chg.title)}</h3>
          <p class="challenge-prompt">${esc(chg.prompt)}</p>
          <div class="spot-box">
            ${tokens.map((t, i) => t.clickable
              ? `${esc(t.lead)}<span class="spot-tok" data-ti="${i}">${esc(t.word)}</span>${esc(t.punct)}`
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
      <div class="chapter-eyebrow">Bravo ! Lecture terminée (${currentBook.wordCount} mots en VO)</div>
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
        <p class="next-cliff">Ta lecture est enregistrée sur ton appareil. Prêt pour un autre texte de l'étagère ?</p>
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

  // ---------------- AUDIO DOCK: BLOB MP3 + WEB SPEECH API TTS ----------------
  const speeds = [1, 1.15, 0.85];
  let speedIdx = 0;

  function fmtTime(sec) {
    if (!Number.isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function setActiveSentenceEl(el, forceScroll) {
    if (el !== activeSentenceEl) {
      if (activeSentenceEl) activeSentenceEl.classList.remove('sent-active');
      activeSentenceEl = el;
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

  function extractSentenceText(sentEl) {
    const clone = sentEl.cloneNode(true);
    clone.querySelectorAll('.gl-syn').forEach((n) => n.remove());
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }

  function pickTtsVoice(lang) {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const exact = voices.find((v) => v.lang && v.lang.toLowerCase() === lang.toLowerCase());
    if (exact) return exact;
    const prefix = lang.split('-')[0].toLowerCase();
    return voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(prefix)) || null;
  }

  function updateTtsDockUi() {
    const total = sentenceEls.length;
    audSeek.value = String(Math.min(ttsIndex, Math.max(0, total - 1)));
    audTime.textContent = total ? `Phrase ${ttsIndex + 1} / ${total}` : '0 / 0';
    audPlay.textContent = ttsPlaying ? '❚❚' : '▶';
  }

  function stopTts() {
    ttsSpeakToken++;
    ttsPlaying = false;
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    if (ttsMode) updateTtsDockUi();
  }

  function initTtsChapter() {
    ttsMode = true;
    ttsPlaying = false;
    ttsIndex = 0;
    audBadge.textContent = currentBook.audioBadge;
    audSeek.min = '0';
    audSeek.max = String(Math.max(0, sentenceEls.length - 1));
    audSeek.step = '1';
    audioDock.hidden = false;
    updateTtsDockUi();
  }

  function speakTtsFrom(idx) {
    if (!ttsMode || !sentenceEls.length || !('speechSynthesis' in window)) return;
    ttsSpeakToken++;
    const myToken = ttsSpeakToken;
    try { window.speechSynthesis.cancel(); } catch {}

    ttsIndex = Math.max(0, Math.min(idx, sentenceEls.length - 1));
    ttsPlaying = true;
    setActiveSentenceEl(sentenceEls[ttsIndex], true);
    updateTtsDockUi();

    const speakNext = (curIdx) => {
      if (myToken !== ttsSpeakToken || !ttsPlaying) return;
      if (curIdx >= sentenceEls.length) {
        ttsPlaying = false;
        ttsIndex = 0;
        setActiveSentenceEl(null, false);
        updateTtsDockUi();
        return;
      }
      ttsIndex = curIdx;
      setActiveSentenceEl(sentenceEls[curIdx], false);
      updateTtsDockUi();

      const text = extractSentenceText(sentenceEls[curIdx]);
      const utt = new SpeechSynthesisUtterance(text);
      utt.lang = currentBook.ttsLang;
      const voice = pickTtsVoice(currentBook.ttsLang);
      if (voice) utt.voice = voice;
      utt.rate = speeds[speedIdx];
      utt.onend = () => {
        if (myToken !== ttsSpeakToken || !ttsPlaying) return;
        speakNext(curIdx + 1);
      };
      utt.onerror = () => {
        if (myToken !== ttsSpeakToken) return;
        ttsPlaying = false;
        updateTtsDockUi();
      };
      window.speechSynthesis.speak(utt);
    };

    speakNext(ttsIndex);
  }

  function jumpToTtsSentence(idx, autoPlay) {
    if (!ttsMode || !sentenceEls.length) return;
    ttsIndex = Math.max(0, Math.min(idx, sentenceEls.length - 1));
    setActiveSentenceEl(sentenceEls[ttsIndex], true);
    updateTtsDockUi();
    if (autoPlay || ttsPlaying) speakTtsFrom(ttsIndex);
  }

  function getAudioBounds() {
    const start = Number.isFinite(audioSegStart) ? audioSegStart : 0;
    const end = Number.isFinite(audioSegEnd)
      ? audioSegEnd
      : (Number.isFinite(audioEl.duration) ? audioEl.duration : start);
    const dur = Math.max(0.01, end - start);
    return { start, end, dur };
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
    if (ttsMode || !sentenceEls.length) return;
    const { start, end } = getAudioBounds();
    if (Number.isFinite(audioSegEnd) && !audioEl.paused && audioEl.currentTime >= end) {
      audioEl.pause();
      audioEl.currentTime = end;
      return;
    }
    if (audioEl.paused && audioEl.currentTime <= start + 0.05) {
      setActiveSentenceEl(null, false);
      return;
    }
    const target = findSentenceAt(audioEl.currentTime);
    setActiveSentenceEl(target, forceScroll);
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

  function loadChapterAudio(url, expectedDuration, segStart = 0, segEnd = null) {
    const token = ++audioLoadToken;
    stopSyncLoop();
    audioEl.pause();
    audioSegStart = Number.isFinite(segStart) ? segStart : 0;
    audioSegEnd = Number.isFinite(segEnd) ? segEnd : null;
    audPlay.textContent = '▶';
    audSeek.value = '0';
    const previewDur = Number.isFinite(audioSegEnd) ? Math.max(0.01, audioSegEnd - audioSegStart) : expectedDuration;
    audTime.textContent = previewDur ? `0:00 / ${fmtTime(previewDur)}` : 'Chargement…';

    const seekToSegmentStart = () => {
      if (token !== audioLoadToken) return;
      if (Number.isFinite(audioEl.duration)) {
        audioEl.currentTime = Math.max(0, Math.min(audioSegStart, Math.max(0, audioEl.duration - 0.05)));
      }
      audioEl.playbackRate = speeds[speedIdx];
      const { dur } = getAudioBounds();
      audSeek.value = '0';
      audTime.textContent = `0:00 / ${fmtTime(dur)}`;
    };

    if (currentAudioUrl === url && audioEl.readyState >= 1) {
      seekToSegmentStart();
      audioLoadingPromise = Promise.resolve();
      return;
    }

    const attachSrc = (src) => {
      if (token !== audioLoadToken) return;
      currentAudioUrl = url;
      audioEl.src = src;
      audioEl.playbackRate = speeds[speedIdx];
      audioEl.load();
    };

    if (audioBlobUrlCache.has(url)) {
      attachSrc(audioBlobUrlCache.get(url));
      audioLoadingPromise = waitMetadata(audioEl).then(seekToSegmentStart);
      return;
    }

    // Fetch full MP3 once into memory as a Blob -> zero Range/network stutter!
    audioLoadingPromise = (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        audioBlobUrlCache.set(url, blobUrl);
        attachSrc(blobUrl);
        await waitMetadata(audioEl);
        seekToSegmentStart();
      } catch {
        attachSrc(url);
        await waitMetadata(audioEl);
        seekToSegmentStart();
      }
    })();
  }

  async function jumpToTime(sec, autoPlay) {
    const token = audioLoadToken;
    if (audioLoadingPromise) await audioLoadingPromise;
    if (token !== audioLoadToken) return;
    const { start, end } = getAudioBounds();
    const maxSec = Number.isFinite(audioEl.duration) ? Math.min(end, audioEl.duration) : end;
    audioEl.currentTime = Math.max(start, Math.min(sec, Math.max(start, maxSec - 0.05)));
    audioEl.playbackRate = speeds[speedIdx];
    updateActiveSentence(true);
    if (autoPlay && audioEl.paused) {
      audioEl.play().catch(() => {});
    }
  }

  audPlay.addEventListener('click', async () => {
    if (ttsMode) {
      if (ttsPlaying) stopTts();
      else speakTtsFrom(ttsIndex);
      return;
    }
    const token = audioLoadToken;
    if (audioLoadingPromise) await audioLoadingPromise;
    if (token !== audioLoadToken) return;
    if (audioEl.paused) {
      const { start, end } = getAudioBounds();
      if (audioEl.currentTime < start || (Number.isFinite(audioSegEnd) && audioEl.currentTime >= end - 0.15)) {
        audioEl.currentTime = start;
      }
      audioEl.playbackRate = speeds[speedIdx];
      audioEl.play().catch(() => {});
    } else {
      audioEl.pause();
    }
  });
  audBack10.addEventListener('click', () => {
    if (ttsMode) {
      jumpToTtsSentence(Math.max(0, ttsIndex - 1), ttsPlaying);
      return;
    }
    const { start } = getAudioBounds();
    audioEl.currentTime = Math.max(start, audioEl.currentTime - 10);
    updateActiveSentence(false);
  });
  audSpeed.addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % speeds.length;
    audSpeed.textContent = `${speeds[speedIdx]}×`;
    if (ttsMode) {
      if (ttsPlaying) speakTtsFrom(ttsIndex);
      return;
    }
    audioEl.playbackRate = speeds[speedIdx];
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
    if (ttsMode) {
      ttsIndex = Math.max(0, Math.min(Math.round(Number(audSeek.value)), Math.max(0, sentenceEls.length - 1)));
      setActiveSentenceEl(sentenceEls[ttsIndex] || null, true);
      updateTtsDockUi();
      return;
    }
    if (audioEl.duration) {
      const { start, dur } = getAudioBounds();
      audioEl.currentTime = start + (Number(audSeek.value) / 100) * dur;
      updateActiveSentence(false);
    }
  });
  audSeek.addEventListener('change', () => {
    if (ttsMode && ttsPlaying) {
      speakTtsFrom(ttsIndex);
    }
  });
  audioEl.addEventListener('play', () => {
    if (ttsMode) return;
    audPlay.textContent = '❚❚';
    updateActiveSentence(false);
    startSyncLoop();
  });
  audioEl.addEventListener('pause', () => {
    if (ttsMode) return;
    audPlay.textContent = '▶';
    stopSyncLoop();
  });
  audioEl.addEventListener('ended', () => {
    if (ttsMode) return;
    audPlay.textContent = '▶';
    stopSyncLoop();
  });
  audioEl.addEventListener('seeked', () => {
    if (!ttsMode) updateActiveSentence(false);
  });
  audioEl.addEventListener('loadedmetadata', () => {
    if (ttsMode) return;
    const { start, dur } = getAudioBounds();
    const rel = Math.max(0, Math.min(dur, audioEl.currentTime - start));
    audTime.textContent = `${fmtTime(rel)} / ${fmtTime(dur)}`;
  });
  audioEl.addEventListener('timeupdate', () => {
    if (ttsMode) return;
    if (audioEl.duration) {
      const { start, end, dur } = getAudioBounds();
      if (Number.isFinite(audioSegEnd) && !audioEl.paused && audioEl.currentTime >= end) {
        audioEl.pause();
        audioEl.currentTime = end;
      }
      const rel = Math.max(0, Math.min(dur, audioEl.currentTime - start));
      audSeek.value = String((rel / dur) * 100);
      audTime.textContent = `${fmtTime(rel)} / ${fmtTime(dur)}`;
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
  document.querySelectorAll('[data-gloss-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      state.glossMode = b.dataset.glossMode === 'fr' ? 'fr' : 'vo';
      saveState();
      applySettings();
    });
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

  // Filters (Language & Level)
  document.querySelectorAll('.lang-filter-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.langFilter = b.dataset.langFilter;
      saveState();
      applySettings();
      renderShelf();
    });
  });
  document.querySelectorAll('.filter-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.filter = b.dataset.filter;
      saveState();
      applySettings();
      renderShelf();
    });
  });

  // ---------------- TOAST HELPER ----------------
  const appToast = $('#app-toast');
  let toastTimer = null;
  function showToast(msg) {
    if (!appToast) return;
    appToast.textContent = msg;
    appToast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { appToast.hidden = true; }, 3400);
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }

  // ---------------- VOCAB NOTEBOOK (EXPAND, FILTER, DELETE, EXPORT) ----------------
  const vocabSheet = $('#vocab-sheet');
  const vocabToolbar = $('#vocab-toolbar');
  const vocabSearchInput = $('#vocab-search');
  const vocabModalCount = $('#vocab-modal-count');
  const btnExpandVocab = $('#btn-expand-vocab');
  let vocabLangFilter = 'all';
  let vocabSearchQuery = '';

  function getFilteredVocabEntries() {
    const q = vocabSearchQuery.trim().toLowerCase();
    return state.vocab
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
        const lang = (item.lang || 'en').toLowerCase();
        if (vocabLangFilter !== 'all' && lang !== vocabLangFilter) return false;
        if (!q) return true;
        return (
          (item.word || '').toLowerCase().includes(q) ||
          (item.syn || '').toLowerCase().includes(q) ||
          (item.fr || '').toLowerCase().includes(q) ||
          (item.bookTitle || '').toLowerCase().includes(q)
        );
      });
  }

  function renderVocabList() {
    const total = state.vocab.length;
    vocabBadge.textContent = String(total);
    if (vocabToolbar) vocabToolbar.hidden = total === 0;

    const entries = getFilteredVocabEntries();
    if (vocabModalCount) {
      if (total === 0) {
        vocabModalCount.textContent = '';
      } else if (entries.length !== total) {
        vocabModalCount.textContent = `${entries.length} / ${total} mots`;
      } else {
        vocabModalCount.textContent = `${total} mot${total > 1 ? 's' : ''}`;
      }
    }

    if (total === 0) {
      vocabList.innerHTML = '<p style="color:var(--ink-soft);font-size:0.9rem">Tu n\'as encore cliqué sur aucun mot. Ouvre un livre et clique sur un mot souligné pour l\'ajouter ici !</p>';
      return;
    }

    if (entries.length === 0) {
      vocabList.innerHTML = '<p style="color:var(--ink-soft);font-size:0.9rem">Aucun mot ne correspond à ce filtre.</p>';
      return;
    }

    vocabList.innerHTML = entries.map(({ item: v, idx }) => {
      const langCode = (v.lang || 'en').toUpperCase();
      const showFr = v.fr && v.fr !== v.syn;
      return `
        <div class="vocab-item">
          <div class="vocab-item-main">
            <div>
              <span class="vocab-lang-tag">${esc(langCode)}</span><span class="vocab-en">${esc(v.word)}</span>
              ${v.bookTitle ? `<span class="vocab-book">· ${esc(v.bookTitle)}</span>` : ''}
            </div>
            <div class="vocab-glosses">
              <div class="vocab-syn">= ${esc(v.syn)}</div>
              ${showFr ? `<div class="vocab-fr">→ ${esc(v.fr)}</div>` : ''}
            </div>
          </div>
          <button type="button" class="vocab-del-btn" data-vocab-del="${idx}" aria-label="Supprimer ${esc(v.word)} du carnet" title="Supprimer ce mot">✕</button>
        </div>`;
    }).join('');
  }

  function buildVocabPlainText(entries) {
    const lines = [
      'Mon carnet de mots — Read in VO',
      `Exporté le ${new Date().toLocaleDateString('fr-FR')} (${entries.length} mot${entries.length > 1 ? 's' : ''})`,
      '----------------------------------------',
    ];
    entries.forEach(({ item: v }) => {
      const lang = (v.lang || 'en').toUpperCase();
      const frPart = v.fr && v.fr !== v.syn ? ` → ${v.fr}` : '';
      const bookPart = v.bookTitle ? ` (${v.bookTitle})` : '';
      lines.push(`[${lang}] ${v.word} = ${v.syn}${frPart}${bookPart}`);
    });
    return lines.join('\n');
  }

  // ---------------- VOCAB FLASHCARDS SELF-TEST MODE ----------------
  const vocabFlashcardStage = $('#vocab-flashcard-stage');
  const vocabModalDesc = $('#vocab-modal-desc');
  let fcActive = false;
  let fcDeck = [];
  let fcIdx = 0;
  let fcFlipped = false;
  let fcKnown = 0;
  let fcMissed = [];

  function shuffleArray(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function speakVocabWord(word, lang) {
    if (!('speechSynthesis' in window) || !word) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(word);
      u.lang = lang === 'es' ? 'es-ES' : lang === 'de' ? 'de-DE' : 'en-GB';
      u.rate = 0.92;
      window.speechSynthesis.speak(u);
    } catch {}
  }

  function exitFlashcardMode() {
    fcActive = false;
    if (vocabSheet) vocabSheet.classList.remove('fc-mode');
    if (vocabModalCount) vocabModalCount.hidden = false;
    if (vocabFlashcardStage) vocabFlashcardStage.hidden = true;
    if (vocabList) vocabList.hidden = false;
    if (vocabModalDesc) vocabModalDesc.hidden = false;
    if (vocabToolbar) vocabToolbar.hidden = state.vocab.length === 0;
    renderVocabList();
  }

  function startFlashcardSession(items) {
    if (!items || !items.length) {
      showToast('Aucun mot à réviser dans cette sélection.');
      return;
    }
    fcActive = true;
    fcDeck = shuffleArray(items);
    fcIdx = 0;
    fcFlipped = false;
    fcKnown = 0;
    fcMissed = [];
    if (vocabSheet) vocabSheet.classList.add('fc-mode');
    if (vocabModalCount) vocabModalCount.hidden = true;
    if (vocabList) vocabList.hidden = true;
    if (vocabToolbar) vocabToolbar.hidden = true;
    if (vocabModalDesc) vocabModalDesc.hidden = true;
    if (vocabFlashcardStage) vocabFlashcardStage.hidden = false;
    renderFlashcardStage();
  }

  function gradeFlashcard(known) {
    if (!fcActive || fcIdx >= fcDeck.length) return;
    const card = fcDeck[fcIdx];
    if (known) {
      fcKnown++;
    } else {
      fcMissed.push(card);
    }
    fcIdx++;
    fcFlipped = false;
    renderFlashcardStage();
  }

  function renderFlashcardStage() {
    if (!vocabFlashcardStage) return;
    const total = fcDeck.length;

    if (fcIdx >= total) {
      const pct = total ? Math.round((fcKnown / total) * 100) : 0;
      const emoji = pct === 100 ? '🏆' : pct >= 70 ? '🎉' : '💪';
      vocabFlashcardStage.innerHTML = `
        <div class="fc-topbar">
          <button type="button" id="fc-back" class="vocab-action-btn">← Retour au carnet</button>
          <span class="fc-meta"><strong>Session terminée</strong></span>
        </div>
        <div class="fc-progress-track"><div class="fc-progress-fill" style="width:100%"></div></div>
        <div class="fc-done">
          <div class="fc-done-emoji" aria-hidden="true">${emoji}</div>
          <h3>${fcKnown} / ${total} mot${total > 1 ? 's' : ''} maîtrisé${fcKnown > 1 ? 's' : ''} !</h3>
          <p>${fcMissed.length ? `Il te reste ${fcMissed.length} mot${fcMissed.length > 1 ? 's' : ''} à revoir pour atteindre 100 %.` : 'Sans faute ! Tu connais tous les mots de cette série.'}</p>
          <div class="fc-actions">
            ${fcMissed.length ? `<button type="button" id="fc-retry-missed" class="fc-btn fc-btn-good">↻ Revoir les ${fcMissed.length} mot${fcMissed.length > 1 ? 's' : ''} raté${fcMissed.length > 1 ? 's' : ''}</button>` : ''}
            <button type="button" id="fc-restart-all" class="fc-btn">🔀 Tout recommencer</button>
          </div>
        </div>`;
      $('#fc-back').addEventListener('click', exitFlashcardMode);
      const retryBtn = $('#fc-retry-missed');
      if (retryBtn) retryBtn.addEventListener('click', () => startFlashcardSession(fcMissed));
      $('#fc-restart-all').addEventListener('click', () => startFlashcardSession(fcDeck));
      return;
    }

    const v = fcDeck[fcIdx];
    const langCode = (v.lang || 'en').toUpperCase();
    const showFr = v.fr && v.fr !== v.syn;
    const progressPct = Math.round((fcIdx / total) * 100);
    const hasTts = 'speechSynthesis' in window;

    vocabFlashcardStage.innerHTML = `
      <div class="fc-topbar">
        <button type="button" id="fc-back" class="vocab-action-btn">← Retour au carnet</button>
        <span class="fc-meta">Carte <strong>${fcIdx + 1} / ${total}</strong> · ✓ ${fcKnown} · ↻ ${fcMissed.length}</span>
      </div>
      <div class="fc-progress-track"><div class="fc-progress-fill" style="width:${progressPct}%"></div></div>
      <div class="fc-card-scene">
        <div id="fc-card" class="fc-card${fcFlipped ? ' flipped' : ''}" role="button" tabindex="0" aria-label="Retourner la flashcard">
          <div class="fc-face fc-front">
            <div class="fc-badge-row">
              <span class="vocab-lang-tag">${esc(langCode)}</span>
              ${v.bookTitle ? `<span class="fc-book">${esc(v.bookTitle)}</span>` : ''}
            </div>
            <div class="fc-word">${esc(v.word)}</div>
            ${hasTts ? `<button type="button" id="fc-speak" class="fc-speak-btn" aria-label="Écouter la prononciation">🔊 Écouter</button>` : ''}
            <div class="fc-hint">Clique sur la carte (ou Espace) pour voir la réponse</div>
          </div>
          <div class="fc-face fc-back">
            <div class="fc-back-word">${esc(v.word)}</div>
            <div class="fc-back-syn">= ${esc(v.syn)}</div>
            ${showFr ? `<div class="fc-back-fr">→ ${esc(v.fr)}</div>` : ''}
            <div class="fc-hint">Clique pour retourner</div>
          </div>
        </div>
      </div>
      <div class="fc-actions">
        <button type="button" id="fc-again" class="fc-btn fc-btn-again">↻ À revoir</button>
        <button type="button" id="fc-good" class="fc-btn fc-btn-good">✓ Je sais !</button>
      </div>`;

    $('#fc-back').addEventListener('click', exitFlashcardMode);
    const cardEl = $('#fc-card');
    const toggleFlip = () => {
      fcFlipped = !fcFlipped;
      cardEl.classList.toggle('flipped', fcFlipped);
    };
    cardEl.addEventListener('click', toggleFlip);
    cardEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFlip(); }
    });
    const speakBtn = $('#fc-speak');
    if (speakBtn) {
      speakBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        speakVocabWord(v.word, v.lang || 'en');
      });
    }
    $('#fc-again').addEventListener('click', () => gradeFlashcard(false));
    $('#fc-good').addEventListener('click', () => gradeFlashcard(true));
  }

  $('#btn-vocab-drawer').addEventListener('click', () => {
    exitFlashcardMode();
    vocabModal.hidden = false;
  });

  function closeVocabModal() {
    exitFlashcardMode();
    vocabModal.hidden = true;
  }

  $('#btn-close-vocab').addEventListener('click', closeVocabModal);
  vocabModal.addEventListener('click', (e) => { if (e.target === vocabModal) closeVocabModal(); });

  if (btnExpandVocab && vocabSheet) {
    btnExpandVocab.addEventListener('click', () => {
      const expanded = vocabSheet.classList.toggle('expanded');
      btnExpandVocab.setAttribute('aria-pressed', String(expanded));
      btnExpandVocab.innerHTML = expanded
        ? '<span aria-hidden="true">⤡</span> <span class="hide-xs">Réduire</span>'
        : '<span aria-hidden="true">⤢</span> <span class="hide-xs">En grand</span>';
      btnExpandVocab.title = expanded ? 'Réduire le carnet' : 'Ouvrir en grand';
    });
  }

  vocabList.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-vocab-del]');
    if (!delBtn) return;
    const idx = Number(delBtn.dataset.vocabDel);
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.vocab.length) return;
    const removed = state.vocab.splice(idx, 1)[0];
    saveState();
    renderVocabList();
    if (removed) showToast(`« ${removed.word} » retiré du carnet.`);
  });

  if (vocabSearchInput) {
    vocabSearchInput.addEventListener('input', () => {
      vocabSearchQuery = vocabSearchInput.value;
      renderVocabList();
    });
  }

  document.querySelectorAll('.vocab-lang-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      vocabLangFilter = btn.dataset.vocabLang || 'all';
      document.querySelectorAll('.vocab-lang-pill').forEach((b) => {
        const active = b.dataset.vocabLang === vocabLangFilter;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      renderVocabList();
    });
  });

  $('#btn-vocab-quiz').addEventListener('click', () => {
    const items = getFilteredVocabEntries().map((e) => e.item);
    startFlashcardSession(items);
  });

  $('#btn-vocab-export-txt').addEventListener('click', () => {
    const entries = getFilteredVocabEntries();
    if (!entries.length) return;
    downloadFile('mon-carnet-read-in-vo.txt', buildVocabPlainText(entries), 'text/plain;charset=utf-8');
    showToast('Carnet exporté en .txt !');
  });

  $('#btn-vocab-copy').addEventListener('click', async () => {
    const entries = getFilteredVocabEntries();
    if (!entries.length) return;
    try {
      await copyText(buildVocabPlainText(entries));
      showToast('Carnet copié dans le presse-papiers !');
    } catch {
      showToast('Impossible de copier automatiquement.');
    }
  });

  $('#btn-vocab-print').addEventListener('click', () => {
    if (!state.vocab.length) return;
    window.print();
  });

  $('#btn-vocab-clear').addEventListener('click', () => {
    if (!state.vocab.length) return;
    if (!window.confirm(`Supprimer les ${state.vocab.length} mots de ton carnet ?`)) return;
    state.vocab = [];
    saveState();
    renderVocabList();
    showToast('Carnet vidé.');
  });

  document.addEventListener('keydown', (e) => {
    if (!fcActive || vocabModal.hidden || fcIdx >= fcDeck.length) return;
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === ' ') {
      e.preventDefault();
      const cardEl = $('#fc-card');
      if (cardEl) {
        fcFlipped = !fcFlipped;
        cardEl.classList.toggle('flipped', fcFlipped);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      gradeFlashcard(false);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      gradeFlashcard(true);
    }
  });

  // ---------------- CROSS-DEVICE SYNC (TRANSFER LINK + JSON BACKUP) ----------------
  const syncModal = $('#sync-modal');
  const syncLinkStatus = $('#sync-link-status');
  const syncFileStatus = $('#sync-file-status');
  const btnSyncShare = $('#btn-sync-share-link');

  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(str) {
    const pad = '='.repeat((4 - (str.length % 4)) % 4);
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function encodeSyncPayload(obj) {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(obj));
    if (typeof CompressionStream === 'function') {
      try {
        const cs = new CompressionStream('deflate-raw');
        const writer = cs.writable.getWriter();
        writer.write(jsonBytes);
        writer.close();
        const buf = await new Response(cs.readable).arrayBuffer();
        return 'z.' + bytesToBase64Url(new Uint8Array(buf));
      } catch {}
    }
    return 'j.' + bytesToBase64Url(jsonBytes);
  }

  async function decodeSyncPayload(token) {
    if (!token || token.length < 3) throw new Error('Token invalide');
    const prefix = token.slice(0, 2);
    const raw = base64UrlToBytes(token.slice(2));
    if (prefix === 'z.') {
      if (typeof DecompressionStream !== 'function') throw new Error('Décompression non supportée');
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(raw);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return JSON.parse(new TextDecoder().decode(buf));
    }
    if (prefix === 'j.') {
      return JSON.parse(new TextDecoder().decode(raw));
    }
    throw new Error('Format inconnu');
  }

  function buildExportStateObject() {
    return {
      v: 1,
      theme: state.theme,
      scale: state.scale,
      dys: !!state.dys,
      hints: !!state.hints,
      follow: !!state.follow,
      glossMode: state.glossMode || 'vo',
      progress: state.progress || {},
      vocab: Array.isArray(state.vocab) ? state.vocab : [],
    };
  }

  function mergeIncomingState(incoming) {
    if (!incoming || typeof incoming !== 'object') throw new Error('Données invalides');
    const allowedThemes = ['paper', 'sepia', 'night'];
    if (allowedThemes.includes(incoming.theme)) state.theme = incoming.theme;
    if (typeof incoming.scale === 'number' && incoming.scale >= 0.7 && incoming.scale <= 1.8) {
      state.scale = incoming.scale;
    }
    if (typeof incoming.dys === 'boolean') state.dys = incoming.dys;
    if (typeof incoming.hints === 'boolean') state.hints = incoming.hints;
    if (typeof incoming.follow === 'boolean') state.follow = incoming.follow;
    if (incoming.glossMode === 'vo' || incoming.glossMode === 'fr') state.glossMode = incoming.glossMode;

    // Merge book progress (keep furthest advancement per book)
    if (incoming.progress && typeof incoming.progress === 'object') {
      state.progress = state.progress || {};
      Object.keys(incoming.progress).forEach((bookId) => {
        const inc = incoming.progress[bookId];
        if (!inc || typeof inc !== 'object') return;
        const cur = state.progress[bookId];
        if (!cur) {
          state.progress[bookId] = {
            chapterIndex: Number(inc.chapterIndex) || 0,
            maxVisited: Number(inc.maxVisited) || 0,
            finished: !!inc.finished,
          };
        } else {
          state.progress[bookId] = {
            chapterIndex: Math.max(Number(cur.chapterIndex) || 0, Number(inc.chapterIndex) || 0),
            maxVisited: Math.max(Number(cur.maxVisited) || 0, Number(inc.maxVisited) || 0),
            finished: !!cur.finished || !!inc.finished,
          };
        }
      });
    }

    // Merge vocab without duplicates
    let addedWords = 0;
    if (Array.isArray(incoming.vocab)) {
      const seen = new Set(
        state.vocab.map((v) => `${(v.lang || 'en').toLowerCase()}::${(v.word || '').toLowerCase()}`)
      );
      incoming.vocab.forEach((v) => {
        if (!v || typeof v.word !== 'string' || !v.word.trim()) return;
        const key = `${(v.lang || 'en').toLowerCase()}::${v.word.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          state.vocab.push({
            word: v.word,
            syn: v.syn || '',
            fr: v.fr || v.syn || '',
            bookTitle: v.bookTitle || '',
            lang: v.lang || 'en',
          });
          addedWords++;
        }
      });
    }

    saveState();
    applySettings();
    renderShelf();
    return addedWords;
  }

  async function buildTransferUrl() {
    const token = await encodeSyncPayload(buildExportStateObject());
    const base = `${location.origin}${location.pathname}`;
    return `${base}#sync=${token}`;
  }

  async function tryImportFromUrlHash() {
    if (!location.hash || !location.hash.startsWith('#sync=')) return;
    const token = location.hash.slice('#sync='.length);
    try {
      const data = await decodeSyncPayload(token);
      const added = mergeIncomingState(data);
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      const detail = added > 0 ? ` (+${added} mot${added > 1 ? 's' : ''})` : '';
      showToast(`Progression et carnet synchronisés${detail} !`);
    } catch {
      showToast('Lien de transfert invalide ou incomplet.');
    }
  }

  if (btnSyncShare && typeof navigator.share === 'function') {
    btnSyncShare.hidden = false;
  }

  $('#btn-sync-modal').addEventListener('click', () => {
    if (syncLinkStatus) { syncLinkStatus.textContent = ''; syncLinkStatus.classList.remove('error'); }
    if (syncFileStatus) { syncFileStatus.textContent = ''; syncFileStatus.classList.remove('error'); }
    syncModal.hidden = false;
  });
  $('#btn-close-sync').addEventListener('click', () => { syncModal.hidden = true; });
  syncModal.addEventListener('click', (e) => { if (e.target === syncModal) syncModal.hidden = true; });

  $('#btn-sync-copy-link').addEventListener('click', async () => {
    try {
      const url = await buildTransferUrl();
      await copyText(url);
      if (syncLinkStatus) {
        syncLinkStatus.classList.remove('error');
        syncLinkStatus.textContent = 'Lien copié ! Ouvre-le sur ton téléphone ou ton autre PC.';
      }
      showToast('Lien de transfert copié !');
    } catch {
      if (syncLinkStatus) {
        syncLinkStatus.classList.add('error');
        syncLinkStatus.textContent = 'Impossible de copier le lien. Utilise le fichier de sauvegarde ci-dessous.';
      }
    }
  });

  if (btnSyncShare) {
    btnSyncShare.addEventListener('click', async () => {
      try {
        const url = await buildTransferUrl();
        await navigator.share({
          title: 'Ma sauvegarde Read in VO',
          text: 'Ouvre ce lien pour retrouver ta progression et ton carnet Read in VO :',
          url,
        });
      } catch {}
    });
  }

  $('#btn-sync-export-json').addEventListener('click', () => {
    const payload = JSON.stringify(buildExportStateObject(), null, 2);
    downloadFile('read-in-vo-sauvegarde.json', payload, 'application/json;charset=utf-8');
    if (syncFileStatus) {
      syncFileStatus.classList.remove('error');
      syncFileStatus.textContent = 'Fichier de sauvegarde téléchargé.';
    }
    showToast('Sauvegarde .json téléchargée !');
  });

  $('#input-sync-import-json').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const added = mergeIncomingState(parsed);
      const msg = added > 0
        ? `Sauvegarde importée et fusionnée (+${added} mot${added > 1 ? 's' : ''}) !`
        : 'Sauvegarde importée et fusionnée !';
      if (syncFileStatus) {
        syncFileStatus.classList.remove('error');
        syncFileStatus.textContent = msg;
      }
      showToast(msg);
    } catch {
      if (syncFileStatus) {
        syncFileStatus.classList.add('error');
        syncFileStatus.textContent = 'Fichier invalide. Choisis une sauvegarde .json exportée depuis Read in VO.';
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!vocabModal.hidden) vocabModal.hidden = true;
    if (syncModal && !syncModal.hidden) syncModal.hidden = true;
    if (installModal && !installModal.hidden) installModal.hidden = true;
  });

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
    await tryImportFromUrlHash();
    renderShelf();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      const hadController = !!navigator.serviceWorker.controller;
      let swReloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !swReloaded) {
          swReloaded = true;
          window.location.reload();
        }
      });
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
    }
  }
  init();
})();
