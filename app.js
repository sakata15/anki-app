if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const DB_NAME = 'fe_pdf_anki_db';
const STORE_NAME = 'pdf_files';
const EXAMS_LIST_KEY = 'pdf_anki_exams_list_v1';
const DECKS_MAP_KEY = 'pdf_anki_decks_map_v1';
const STICKIES_MAP_KEY = 'pdf_anki_stickies_map_v1';
const STATE_KEY_PREFIX = 'fe_pdf_anki_state_v4_';
const LEGACY_STATE_PREFIX = 'fe_pdf_anki_state_v3_';

const DEFAULT_EXAMS = [
  { id: 'fe', name: '基本情報' },
  { id: 'az900', name: 'AZ-900' },
  { id: 'pl900', name: 'PL-900' }
];

function loadExamList() {
  try {
    const raw = localStorage.getItem(EXAMS_LIST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {}
  localStorage.setItem(EXAMS_LIST_KEY, JSON.stringify(DEFAULT_EXAMS));
  return [...DEFAULT_EXAMS];
}

function saveExamList(list) {
  localStorage.setItem(EXAMS_LIST_KEY, JSON.stringify(list));
}

function loadDecksMap() {
  try {
    const raw = localStorage.getItem(DECKS_MAP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {}
  return {};
}

function saveDecksMap(map) {
  localStorage.setItem(DECKS_MAP_KEY, JSON.stringify(map));
}

function getDecksForExam(examId) {
  const map = loadDecksMap();
  if (!Array.isArray(map[examId]) || map[examId].length === 0) {
    map[examId] = [
      { id: 'default', name: 'メイン教材（テキスト・ドリル）' }
    ];
    saveDecksMap(map);
  }
  return map[examId];
}

function setDecksForExam(examId, decks) {
  const map = loadDecksMap();
  map[examId] = decks;
  saveDecksMap(map);
}

// --- 付箋データ管理 ---
function loadStickiesMap() {
  try {
    const raw = localStorage.getItem(STICKIES_MAP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {}
  return {};
}

function saveStickiesMap(map) {
  localStorage.setItem(STICKIES_MAP_KEY, JSON.stringify(map));
}

function getPageStickyKey(examId, deckId, fileName, pageNum) {
  return `${examId}::${deckId}::${fileName}::p${pageNum}`;
}

function getCurrentPageStickies() {
  if (!currentExam || !currentDeck || !loadedFiles[currentFileIndex]) return [];
  const map = loadStickiesMap();
  const key = getPageStickyKey(currentExam.id, currentDeck.id, loadedFiles[currentFileIndex].displayName, currentPage);
  return Array.isArray(map[key]) ? map[key] : [];
}

function setCurrentPageStickies(list) {
  if (!currentExam || !currentDeck || !loadedFiles[currentFileIndex]) return;
  const map = loadStickiesMap();
  const key = getPageStickyKey(currentExam.id, currentDeck.id, loadedFiles[currentFileIndex].displayName, currentPage);
  if (list.length === 0) {
    delete map[key];
  } else {
    map[key] = list;
  }
  saveStickiesMap(map);
}

let examList = loadExamList();
let currentExam = null;
let currentDeck = null;
let loadedFiles = [];
let currentFileIndex = 0;
let pdfDoc = null;
let currentPage = 1;
let scale = 1.0;
let fitScale = 1.0;
let isAutoFit = true;
let allRevealed = false;
let renderTask = null;

let isPlacingSticky = false;
let pendingStickyPos = { xPct: 0.25, yPct: 0.2 };
let editingStickyId = null;
let selectedStickyColor = 'yellow';

const homeView = document.getElementById('homeView');
const examGrid = document.getElementById('examGrid');
const exportDataBtn = document.getElementById('exportDataBtn');
const importDataInput = document.getElementById('importDataInput');
const backupStatus = document.getElementById('backupStatus');
const deckView = document.getElementById('deckView');
const backToHomeBtn = document.getElementById('backToHomeBtn');
const deckViewTitle = document.getElementById('deckViewTitle');
const deckGrid = document.getElementById('deckGrid');
const studyView = document.getElementById('studyView');
const backToDecksBtn = document.getElementById('backToDecksBtn');
const currentContextBadge = document.getElementById('currentContextBadge');
const pdfInput = document.getElementById('pdfInput');
const fileSelect = document.getElementById('fileSelect');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const pageSelect = document.getElementById('pageSelect');
const addStickyBtn = document.getElementById('addStickyBtn');
const placeBanner = document.getElementById('placeBanner');
const fitBtn = document.getElementById('fitBtn');
const zoomOutBtn = document.getElementById('zoomOutBtn');
const zoomInBtn = document.getElementById('zoomInBtn');
const zoomLabel = document.getElementById('zoomLabel');
const toggleAllBtn = document.getElementById('toggleAllBtn');
const clearStorageBtn = document.getElementById('clearStorageBtn');
const maskCountBadge = document.getElementById('maskCountBadge');
const emptyGuide = document.getElementById('emptyGuide');
const guideTitle = document.getElementById('guideTitle');
const guideTargetText = document.getElementById('guideTargetText');
const pdfStage = document.getElementById('pdfStage');
const canvas = document.getElementById('pdfCanvas');
const ctx = canvas.getContext('2d');
const overlayLayer = document.getElementById('overlayLayer');
const stickyLayer = document.getElementById('stickyLayer');

const stickyModal = document.getElementById('stickyModal');
const stickyModalTitle = document.getElementById('stickyModalTitle');
const stickyTextInput = document.getElementById('stickyTextInput');
const colorSwatches = document.getElementById('colorSwatches');
const stickyIsMaskCheck = document.getElementById('stickyIsMaskCheck');
const stickyCancelBtn = document.getElementById('stickyCancelBtn');
const stickySaveBtn = document.getElementById('stickySaveBtn');

// --- IndexedDB 操作 ---
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'name' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function makeDBKey(examId, deckId, displayName) {
  return `${examId}::${deckId}::${displayName}`;
}

async function getAllRecordsFromDB() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function getRecordExamId(rec) {
  if (rec.examId) return rec.examId;
  if (rec.subject) return rec.subject;
  if (rec.name && rec.name.includes('::')) {
    return rec.name.split('::')[0];
  }
  return 'fe';
}

function getRecordDeckId(rec) {
  if (rec.deckId) return rec.deckId;
  if (rec.name) {
    const parts = rec.name.split('::');
    if (parts.length >= 3) return parts[1];
  }
  return 'default';
}

function belongsToExam(rec, examId) {
  return getRecordExamId(rec) === examId;
}

function belongsToDeck(rec, examId, deckId) {
  return getRecordExamId(rec) === examId && getRecordDeckId(rec) === deckId;
}

async function saveFilesToDB(examId, deckId, items) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    items.forEach(item => {
      store.put({
        name: makeDBKey(examId, deckId, item.displayName),
        examId,
        deckId,
        subject: examId,
        displayName: item.displayName,
        buffer: item.buffer
      });
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadFilesByDeck(examId, deckId) {
  const all = await getAllRecordsFromDB();
  return all
    .filter(rec => belongsToDeck(rec, examId, deckId))
    .map(rec => ({
      dbKey: rec.name,
      displayName: rec.displayName || rec.name.split('::').pop(),
      buffer: rec.buffer
    }));
}

async function clearDeckInDB(examId, deckId) {
  const targetItems = await loadFilesByDeck(examId, deckId);
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    targetItems.forEach(item => store.delete(item.dbKey));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearExamInDB(examId) {
  const all = await getAllRecordsFromDB();
  const targets = all.filter(rec => belongsToExam(rec, examId));
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    targets.forEach(item => store.delete(item.name));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function getStateKey(examId, deckId) {
  return `${STATE_KEY_PREFIX}${examId}__${deckId}`;
}

function saveLastState() {
  if (!currentExam || !currentDeck || !loadedFiles[currentFileIndex]) return;
  localStorage.setItem(getStateKey(currentExam.id, currentDeck.id), JSON.stringify({
    displayName: loadedFiles[currentFileIndex].displayName,
    page: currentPage
  }));
}

// ===== 端末間データ移行（エクスポート / インポート） =====
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

exportDataBtn.addEventListener('click', async () => {
  try {
    exportDataBtn.disabled = true;
    backupStatus.textContent = '⏳ データをまとめています...';

    const allRecords = await getAllRecordsFromDB();
    const serializedFiles = allRecords.map(rec => ({
      name: rec.name,
      examId: getRecordExamId(rec),
      deckId: getRecordDeckId(rec),
      displayName: rec.displayName || rec.name.split('::').pop(),
      base64: arrayBufferToBase64(rec.buffer)
    }));

    const payload = {
      app: 'pdf-anki-note',
      version: 1,
      exportedAt: new Date().toISOString(),
      exams: loadExamList(),
      decksMap: loadDecksMap(),
      stickiesMap: loadStickiesMap(),
      files: serializedFiles
    };

    const jsonStr = JSON.stringify(payload);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const filename = `pdf-anki-backup-${stamp}.json`;

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    backupStatus.textContent = `✅ 書き出し完了！（PDF ${serializedFiles.length}件・付箋含む）`;
  } catch (err) {
    console.error(err);
    backupStatus.textContent = '❌ 書き出しに失敗しました';
  } finally {
    exportDataBtn.disabled = false;
  }
});

importDataInput.addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;

  try {
    backupStatus.textContent = '⏳ バックアップを読み込んでいます...';
    const text = await file.text();
    const payload = JSON.parse(text);

    if (payload.app !== 'pdf-anki-note' || !Array.isArray(payload.files)) {
      alert('このアプリで書き出したバックアップファイル（.json）を選択してください。');
      backupStatus.textContent = '';
      importDataInput.value = '';
      return;
    }

    const ok = confirm(
      `バックアップデータを読み込みますか？\n` +
      `（資格 ${payload.exams ? payload.exams.length : 0}件 / PDF ${payload.files.length}ファイル）\n\n` +
      `※同じ名前のPDFや付箋は上書きされ、現在の端末にある別データはそのまま残ります。`
    );
    if (!ok) {
      backupStatus.textContent = '';
      importDataInput.value = '';
      return;
    }

    // 1. 資格リストのマージ
    if (Array.isArray(payload.exams)) {
      const currentExams = loadExamList();
      const examMap = new Map(currentExams.map(x => [x.id, x]));
      payload.exams.forEach(x => examMap.set(x.id, x));
      examList = Array.from(examMap.values());
      saveExamList(examList);
    }

    // 2. 教材マップのマージ
    if (payload.decksMap && typeof payload.decksMap === 'object') {
      const curDecks = loadDecksMap();
      for (const [examId, deckArr] of Object.entries(payload.decksMap)) {
        if (!Array.isArray(deckArr)) continue;
        const existing = Array.isArray(curDecks[examId]) ? curDecks[examId] : [];
        const dMap = new Map(existing.map(d => [d.id, d]));
        deckArr.forEach(d => dMap.set(d.id, d));
        curDecks[examId] = Array.from(dMap.values());
      }
      saveDecksMap(curDecks);
    }

    // 3. 付箋マップのマージ
    if (payload.stickiesMap && typeof payload.stickiesMap === 'object') {
      const curStickies = loadStickiesMap();
      for (const [pageKey, stArr] of Object.entries(payload.stickiesMap)) {
        if (Array.isArray(stArr)) {
          curStickies[pageKey] = stArr;
        }
      }
      saveStickiesMap(curStickies);
    }

    // 4. PDFバイナリの復元（IndexedDBへ保存）
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      payload.files.forEach(f => {
        const buf = base64ToArrayBuffer(f.base64);
        const examId = f.examId || 'fe';
        const deckId = f.deckId || 'default';
        const displayName = f.displayName || f.name.split('::').pop();
        store.put({
          name: makeDBKey(examId, deckId, displayName),
          examId,
          deckId,
          subject: examId,
          displayName,
          buffer: buf
        });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    await renderHome();
    backupStatus.textContent = `✅ 復元完了！（PDF ${payload.files.length}件・付箋を読み込みました）`;
  } catch (err) {
    console.error(err);
    alert('ファイルの読み込みに失敗しました。ファイルが破損していないか確認してください。');
    backupStatus.textContent = '❌ 読み込みに失敗しました';
  } finally {
    importDataInput.value = '';
  }
});

// ===== 1. ホーム画面（資格一覧） =====
async function renderHome() {
  setPlacingMode(false);
  studyView.style.display = 'none';
  deckView.style.display = 'none';
  homeView.style.display = 'block';
  currentExam = null;
  currentDeck = null;

  let allRecords = [];
  try {
    allRecords = await getAllRecordsFromDB();
  } catch (e) {}

  examGrid.innerHTML = '';

  examList.forEach(exam => {
    const decks = getDecksForExam(exam.id);
    const fileCount = allRecords.filter(r => belongsToExam(r, exam.id)).length;
    const card = document.createElement('div');
    card.className = 'item-card';

    const title = document.createElement('div');
    title.className = 'item-card-title';
    title.textContent = exam.name;

    const meta = document.createElement('div');
    meta.className = 'item-card-meta';
    meta.innerHTML = `<span>教材 ${decks.length}種類</span><span class="count-pill">計 ${fileCount}ファイル</span>`;

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'card-icon-btn';
    editBtn.title = '資格名を変更';
    editBtn.textContent = '✎';
    editBtn.addEventListener('click', e => {
      e.stopPropagation();
      const nextName = prompt('資格名を変更します：', exam.name);
      if (!nextName || !nextName.trim()) return;
      exam.name = nextName.trim();
      saveExamList(examList);
      renderHome();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'card-icon-btn del';
    delBtn.title = 'この資格を削除';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!confirm(`「${exam.name}」を一覧から削除しますか？\n（中の教材とPDFデータもすべて削除されます）`)) return;
      await clearExamInDB(exam.id);
      const dMap = loadDecksMap();
      delete dMap[exam.id];
      saveDecksMap(dMap);
      examList = examList.filter(x => x.id !== exam.id);
      saveExamList(examList);
      renderHome();
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    card.appendChild(actions);
    card.appendChild(title);
    card.appendChild(meta);
    card.addEventListener('click', () => renderDeckList(exam));
    examGrid.appendChild(card);
  });

  const addCard = document.createElement('div');
  addCard.className = 'add-card';
  addCard.innerHTML = `
    <div class="add-plus">＋</div>
    <div style="font-weight:bold;font-size:0.95rem;">新しい資格を追加</div>
    <div style="font-size:0.75rem;color:#cbd5e1;margin-top:3px;">例：応用情報、ITパスポート など</div>
  `;
  addCard.addEventListener('click', () => {
    const inputName = prompt('追加する資格名を入力してください\n（例：ITパスポート、応用情報、AWS CLF など）');
    if (!inputName || !inputName.trim()) return;
    const newExam = {
      id: 'exam_' + Date.now(),
      name: inputName.trim()
    };
    examList.push(newExam);
    saveExamList(examList);
    renderHome();
  });
  examGrid.appendChild(addCard);
}

// ===== 2. 教材一覧画面 =====
async function renderDeckList(exam) {
  setPlacingMode(false);
  currentExam = exam;
  currentDeck = null;
  homeView.style.display = 'none';
  studyView.style.display = 'none';
  deckView.style.display = 'block';
  deckViewTitle.textContent = exam.name;

  let allRecords = [];
  try {
    allRecords = await getAllRecordsFromDB();
  } catch (e) {}

  const decks = getDecksForExam(exam.id);
  deckGrid.innerHTML = '';

  decks.forEach(deck => {
    const count = allRecords.filter(r => belongsToDeck(r, exam.id, deck.id)).length;
    const card = document.createElement('div');
    card.className = 'item-card';

    const title = document.createElement('div');
    title.className = 'item-card-title';
    title.textContent = deck.name;

    const meta = document.createElement('div');
    meta.className = 'item-card-meta';
    meta.innerHTML = `<span>タップして暗記開始</span><span class="count-pill">${count}ファイル</span>`;

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'card-icon-btn';
    editBtn.title = '教材名を変更';
    editBtn.textContent = '✎';
    editBtn.addEventListener('click', e => {
      e.stopPropagation();
      const nextName = prompt('教材名を変更します：', deck.name);
      if (!nextName || !nextName.trim()) return;
      deck.name = nextName.trim();
      setDecksForExam(exam.id, decks);
      renderDeckList(exam);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'card-icon-btn del';
    delBtn.title = 'この教材を削除';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!confirm(`教材「${deck.name}」を削除しますか？\n（この教材内のPDFデータも削除されます）`)) return;
      await clearDeckInDB(exam.id, deck.id);
      localStorage.removeItem(getStateKey(exam.id, deck.id));
      const updated = decks.filter(d => d.id !== deck.id);
      setDecksForExam(exam.id, updated);
      renderDeckList(exam);
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    card.appendChild(actions);
    card.appendChild(title);
    card.appendChild(meta);
    card.addEventListener('click', () => openDeck(exam, deck));
    deckGrid.appendChild(card);
  });

  const addCard = document.createElement('div');
  addCard.className = 'add-card';
  addCard.innerHTML = `
    <div class="add-plus">＋</div>
    <div style="font-weight:bold;font-size:0.95rem;">新しい教材を追加</div>
    <div style="font-size:0.75rem;color:#cbd5e1;margin-top:3px;">例：テキスト、過去問演習、模擬試験 など</div>
  `;
  addCard.addEventListener('click', () => {
    const inputName = prompt(`「${exam.name}」に追加する教材名を入力してください\n（例：テキスト、過去問、模試、単語帳 など）`);
    if (!inputName || !inputName.trim()) return;
    const newDeck = {
      id: 'deck_' + Date.now(),
      name: inputName.trim()
    };
    decks.push(newDeck);
    setDecksForExam(exam.id, decks);
    renderDeckList(exam);
  });
  deckGrid.appendChild(addCard);
}

// ===== 3. 暗記ページ（PDF閲覧） =====
async function openDeck(exam, deck) {
  currentExam = exam;
  currentDeck = deck;
  homeView.style.display = 'none';
  deckView.style.display = 'none';
  studyView.style.display = 'flex';
  currentContextBadge.textContent = `${exam.name} / ${deck.name}`;

  const saved = await loadFilesByDeck(exam.id, deck.id);
  if (saved.length === 0) {
    loadedFiles = [];
    showEmptyState();
    return;
  }

  saved.sort(naturalSortFiles);
  loadedFiles = saved;
  refreshFileSelectUI();

  let startIdx = 0;
  let startPage = 1;
  const lastStateRaw =
    localStorage.getItem(getStateKey(exam.id, deck.id)) ||
    (deck.id === 'default' ? localStorage.getItem(LEGACY_STATE_PREFIX + exam.id) : null);

  if (lastStateRaw) {
    try {
      const st = JSON.parse(lastStateRaw);
      const foundIdx = loadedFiles.findIndex(x => x.displayName === st.displayName);
      if (foundIdx >= 0) {
        startIdx = foundIdx;
        startPage = st.page || 1;
      }
    } catch (e) {}
  }

  isAutoFit = true;
  await loadChapterByIndex(startIdx, startPage);
}

// --- 付箋 UI 描画・ドラッグ・編集 ---
function setPlacingMode(active) {
  isPlacingSticky = active;
  addStickyBtn.classList.toggle('placing', active);
  addStickyBtn.textContent = active ? '📌 貼付中…' : '📌 ＋付箋';
  placeBanner.style.display = active ? 'block' : 'none';
  pdfStage.classList.toggle('placing-cursor', active);
}

function openStickyModal(mode, stickyObj = null) {
  if (mode === 'create') {
    editingStickyId = null;
    stickyModalTitle.textContent = '📌 新しい付箋を貼る';
    stickyTextInput.value = '';
    selectedStickyColor = 'yellow';
    stickyIsMaskCheck.checked = false;
  } else {
    editingStickyId = stickyObj.id;
    stickyModalTitle.textContent = '✎ 付箋を編集';
    stickyTextInput.value = stickyObj.text;
    selectedStickyColor = stickyObj.color || 'yellow';
    stickyIsMaskCheck.checked = !!stickyObj.isMask;
  }
  updateColorSwatchUI();
  stickyModal.style.display = 'flex';
  setTimeout(() => stickyTextInput.focus(), 50);
}

function closeStickyModal() {
  stickyModal.style.display = 'none';
  editingStickyId = null;
}

function updateColorSwatchUI() {
  colorSwatches.querySelectorAll('.swatch-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.color === selectedStickyColor);
  });
}

colorSwatches.addEventListener('click', e => {
  const btn = e.target.closest('.swatch-btn');
  if (!btn) return;
  selectedStickyColor = btn.dataset.color;
  updateColorSwatchUI();
});

stickyIsMaskCheck.addEventListener('change', () => {
  if (stickyIsMaskCheck.checked && selectedStickyColor === 'yellow') {
    selectedStickyColor = 'blue';
    updateColorSwatchUI();
  }
});

stickyCancelBtn.addEventListener('click', closeStickyModal);

stickySaveBtn.addEventListener('click', () => {
  const text = stickyTextInput.value.trim();
  if (!text) {
    alert('付箋の文字を入力してください');
    return;
  }
  const list = getCurrentPageStickies();
  if (editingStickyId) {
    const target = list.find(s => s.id === editingStickyId);
    if (target) {
      target.text = text;
      target.color = selectedStickyColor;
      target.isMask = stickyIsMaskCheck.checked;
    }
  } else {
    list.push({
      id: 'st_' + Date.now(),
      xPct: pendingStickyPos.xPct,
      yPct: pendingStickyPos.yPct,
      text,
      color: selectedStickyColor,
      isMask: stickyIsMaskCheck.checked
    });
  }
  setCurrentPageStickies(list);
  closeStickyModal();
  renderStickies();
});

function renderStickies() {
  stickyLayer.innerHTML = '';
  const list = getCurrentPageStickies();
  const stageW = pdfStage.offsetWidth || 1;
  const stageH = pdfStage.offsetHeight || 1;

  list.forEach(st => {
    const el = document.createElement('div');
    el.className = `user-sticky color-${st.color || 'yellow'}`;
    if (st.isMask) {
      el.classList.add('is-mask', 'masked');
    }
    el.style.left = `${Math.max(0, Math.min(st.xPct * stageW, stageW - 60))}px`;
    el.style.top = `${Math.max(0, Math.min(st.yPct * stageH, stageH - 36))}px`;

    const head = document.createElement('div');
    head.className = 'sticky-head';
    head.innerHTML = `<span class="sticky-drag-grip">⋮⋮ 移動</span>`;

    const btns = document.createElement('div');
    btns.className = 'sticky-head-btns';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'sticky-mini-btn';
    editBtn.title = '編集';
    editBtn.textContent = '✎';
    editBtn.addEventListener('click', e => {
      e.stopPropagation();
      openStickyModal('edit', st);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'sticky-mini-btn';
    delBtn.title = '付箋をはがす';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (!confirm('この付箋をはがしますか？')) return;
      const updated = getCurrentPageStickies().filter(item => item.id !== st.id);
      setCurrentPageStickies(updated);
      renderStickies();
    });

    btns.appendChild(editBtn);
    btns.appendChild(delBtn);
    head.appendChild(btns);

    const body = document.createElement('div');
    body.className = 'sticky-body';
    body.innerHTML = `<span class="sticky-mask-label">🙈 タップで表示</span><span class="sticky-text"></span>`;
    body.querySelector('.sticky-text').textContent = st.text;

    if (st.isMask) {
      body.addEventListener('click', e => {
        e.stopPropagation();
        el.classList.toggle('masked');
      });
    }

    let startX = 0, startY = 0, origLeft = 0, origTop = 0, isDragging = false;
    head.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      e.stopPropagation();
      isDragging = true;
      el.classList.add('dragging');
      head.setPointerCapture(e.pointerId);
      startX = e.clientX;
      startY = e.clientY;
      origLeft = parseFloat(el.style.left) || 0;
      origTop = parseFloat(el.style.top) || 0;
    });

    head.addEventListener('pointermove', e => {
      if (!isDragging) return;
      const curW = pdfStage.offsetWidth || 1;
      const curH = pdfStage.offsetHeight || 1;
      const nextLeft = Math.max(0, Math.min(origLeft + (e.clientX - startX), curW - el.offsetWidth));
      const nextTop = Math.max(0, Math.min(origTop + (e.clientY - startY), curH - el.offsetHeight));
      el.style.left = `${nextLeft}px`;
      el.style.top = `${nextTop}px`;
    });

    const finishDrag = () => {
      if (!isDragging) return;
      isDragging = false;
      el.classList.remove('dragging');
      const curW = pdfStage.offsetWidth || 1;
      const curH = pdfStage.offsetHeight || 1;
      const finalLeft = parseFloat(el.style.left) || 0;
      const finalTop = parseFloat(el.style.top) || 0;
      const currentList = getCurrentPageStickies();
      const target = currentList.find(item => item.id === st.id);
      if (target) {
        target.xPct = finalLeft / curW;
        target.yPct = finalTop / curH;
        setCurrentPageStickies(currentList);
      }
    };
    head.addEventListener('pointerup', finishDrag);
    head.addEventListener('pointercancel', finishDrag);

    el.appendChild(head);
    el.appendChild(body);
    stickyLayer.appendChild(el);
  });
}

// --- PDF 解析・描画 ---
function isOrangeRGB(r, g, b) {
  return (r >= 200 && g >= 95 && g <= 215 && b <= 90);
}

function toRGB255(args, space) {
  if (space === 'RGB') {
    let [r, g, b] = args;
    if (r <= 1 && g <= 1 && b <= 1) {
      r *= 255; g *= 255; b *= 255;
    }
    return [r, g, b];
  }
  if (space === 'CMYK') {
    const [c, m, y, k] = args;
    return [
      255 * (1 - c) * (1 - k),
      255 * (1 - m) * (1 - k),
      255 * (1 - y) * (1 - k)
    ];
  }
  return [0, 0, 0];
}

function multiplyMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
  ];
}

async function detectOrangeBoxes(page, viewport) {
  const opList = await page.getOperatorList();
  const OPS = pdfjsLib.OPS;

  let ctm = [1, 0, 0, 1, 0, 0];
  const stateStack = [];
  let fillRGB = [0, 0, 0];
  let textMatrix = [1, 0, 0, 1, 0, 0];
  let lineMatrix = [1, 0, 0, 1, 0, 0];
  let fontSize = 11;
  let charSpacing = 0;
  let wordSpacing = 0;
  let horizScale = 1;
  let leading = 0;

  const rawBoxes = [];

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];

    switch (fn) {
      case OPS.save:
        stateStack.push({
          ctm: [...ctm], fillRGB: [...fillRGB], fontSize,
          charSpacing, wordSpacing, horizScale, leading
        });
        break;
      case OPS.restore:
        if (stateStack.length) {
          const st = stateStack.pop();
          ctm = st.ctm;
          fillRGB = st.fillRGB;
          fontSize = st.fontSize;
          charSpacing = st.charSpacing;
          wordSpacing = st.wordSpacing;
          horizScale = st.horizScale;
          leading = st.leading;
        }
        break;
      case OPS.transform:
        ctm = multiplyMatrix(args, ctm);
        break;
      case OPS.setFillRGBColor:
        fillRGB = toRGB255(args, 'RGB');
        break;
      case OPS.setFillCMYKColor:
        fillRGB = toRGB255(args, 'CMYK');
        break;
      case OPS.setFillGray:
        fillRGB = [args[0] * 255, args[0] * 255, args[0] * 255];
        break;
      case OPS.setFillColorN:
      case OPS.setFillColor:
        if (args.length === 3) fillRGB = toRGB255(args, 'RGB');
        else if (args.length === 4) fillRGB = toRGB255(args, 'CMYK');
        break;
      case OPS.beginText:
        textMatrix = [1, 0, 0, 1, 0, 0];
        lineMatrix = [1, 0, 0, 1, 0, 0];
        break;
      case OPS.setFont:
        fontSize = Math.abs(args[1]) || 11;
        break;
      case OPS.setCharSpacing:
        charSpacing = args[0] || 0;
        break;
      case OPS.setWordSpacing:
        wordSpacing = args[0] || 0;
        break;
      case OPS.setHScale:
        horizScale = (args[0] || 100) / 100;
        break;
      case OPS.setLeading:
        leading = args[0] || 0;
        break;
      case OPS.setTextMatrix:
        textMatrix = [...args];
        lineMatrix = [...args];
        break;
      case OPS.moveText:
        lineMatrix = multiplyMatrix([1, 0, 0, 1, args[0], args[1]], lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      case OPS.setLeadingMoveText:
        leading = -args[1];
        lineMatrix = multiplyMatrix([1, 0, 0, 1, args[0], args[1]], lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      case OPS.nextLine:
        lineMatrix = multiplyMatrix([1, 0, 0, 1, 0, -leading], lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      case OPS.showText:
      case OPS.showSpacedText: {
        const glyphs = args[0];
        if (!Array.isArray(glyphs)) break;

        const [r, g, b] = fillRGB;
        const isOrange = isOrangeRGB(r, g, b);

        const startCombined = multiplyMatrix(textMatrix, ctm);
        let totalAdvance = 0;
        let runText = '';

        for (const item of glyphs) {
          if (typeof item === 'number') {
            totalAdvance -= (item / 1000) * fontSize * horizScale;
          } else if (item && typeof item === 'object') {
            const w = item.width !== undefined ? item.width : 1000;
            const ch = item.unicode || '';
            runText += ch;
            const isSpace = ch === ' ';
            const adv = ((w / 1000) * fontSize + charSpacing + (isSpace ? wordSpacing : 0)) * horizScale;
            totalAdvance += adv;
          }
        }

        const endTextMatrix = multiplyMatrix([1, 0, 0, 1, totalAdvance, 0], textMatrix);

        if (isOrange && totalAdvance > 0 && runText.trim().length > 0) {
          const endCombined = multiplyMatrix(endTextMatrix, ctm);
          const x1 = startCombined[4];
          const y1 = startCombined[5];
          const x2 = endCombined[4];
          const h = Math.hypot(startCombined[2], startCombined[3]) * fontSize || fontSize;

          const rect = viewport.convertToViewportRectangle([
            Math.min(x1, x2) - 0.8,
            y1 - h * 0.22,
            Math.max(x1, x2) + 0.8,
            y1 + h * 0.88
          ]);

          const boxH = Math.abs(rect[3] - rect[1]);
          rawBoxes.push({
            left: Math.min(rect[0], rect[2]),
            top: Math.min(rect[1], rect[3]),
            width: Math.abs(rect[2] - rect[0]),
            height: boxH,
            fontPx: boxH * 0.74,
            text: runText
          });
        }

        textMatrix = endTextMatrix;
        break;
      }
    }
  }

  const mergeGap = Math.max(3, 5 * scale);
  rawBoxes.sort((a, b) => (Math.abs(a.top - b.top) < mergeGap ? a.left - b.left : a.top - b.top));
  const merged = [];
  for (const box of rawBoxes) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.top - box.top) < mergeGap &&
      box.left <= prev.left + prev.width + mergeGap
    ) {
      const right = Math.max(prev.left + prev.width, box.left + box.width);
      const bottom = Math.max(prev.top + prev.height, box.top + box.height);
      prev.top = Math.min(prev.top, box.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
      prev.fontPx = Math.max(prev.fontPx, box.fontPx);
      prev.text += box.text;
    } else {
      merged.push({ ...box });
    }
  }

  return merged;
}

function computeFitScale(page) {
  const unscaledViewport = page.getViewport({ scale: 1.0 });
  const availableWidth = Math.max(260, document.documentElement.clientWidth - 16);
  const rawFit = availableWidth / unscaledViewport.width;
  return Math.min(rawFit, 1.35);
}

async function renderPage(num) {
  if (!pdfDoc) return;
  if (renderTask) {
    try { renderTask.cancel(); } catch (e) {}
  }

  allRevealed = false;
  const page = await pdfDoc.getPage(num);

  fitScale = computeFitScale(page);
  if (isAutoFit) {
    scale = fitScale;
  }

  const viewport = page.getViewport({ scale });
  const dpr = Math.max(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  pdfStage.style.width = `${viewport.width}px`;
  pdfStage.style.height = `${viewport.height}px`;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  renderTask = page.render({ canvasContext: ctx, viewport });
  await renderTask.promise;

  overlayLayer.innerHTML = '';
  const boxes = await detectOrangeBoxes(page, viewport);
  const minW = Math.max(8, 12 * scale);
  const minH = Math.max(8, 11 * scale);

  boxes.forEach(b => {
    const mask = document.createElement('div');
    mask.className = 'mask-box';
    mask.style.left = `${b.left}px`;
    mask.style.top = `${b.top}px`;
    mask.style.width = `${Math.max(b.width, minW)}px`;
    mask.style.height = `${Math.max(b.height, minH)}px`;
    mask.title = 'タップで答えを表示 / 非表示';

    const span = document.createElement('span');
    span.className = 'ans-text';
    span.textContent = b.text;
    span.style.fontSize = `${Math.max(b.fontPx, 6)}px`;
    mask.appendChild(span);

    mask.addEventListener('click', e => {
      if (isPlacingSticky) return;
      e.stopPropagation();
      mask.classList.toggle('revealed');
    });
    overlayLayer.appendChild(mask);
  });

  renderStickies();

  maskCountBadge.textContent = `${boxes.length}箇所`;
  pageSelect.value = num;
  prevBtn.disabled = num <= 1;
  nextBtn.disabled = num >= pdfDoc.numPages;
  zoomLabel.textContent = `${Math.round((scale / fitScale) * 100)}%`;
  saveLastState();
}

async function loadChapterByIndex(idx, targetPage = 1) {
  if (!loadedFiles[idx]) return;
  currentFileIndex = idx;
  fileSelect.value = idx;

  const bufCopy = loadedFiles[idx].buffer.slice(0);
  pdfDoc = await pdfjsLib.getDocument({ data: bufCopy }).promise;

  pageSelect.innerHTML = '';
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = `${i}/${pdfDoc.numPages}P`;
    pageSelect.appendChild(opt);
  }

  pageSelect.disabled = false;
  addStickyBtn.disabled = false;
  fitBtn.disabled = false;
  zoomOutBtn.disabled = false;
  zoomInBtn.disabled = false;
  toggleAllBtn.disabled = false;
  clearStorageBtn.disabled = false;

  currentPage = Math.min(Math.max(1, targetPage), pdfDoc.numPages);
  await renderPage(currentPage);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function naturalSortFiles(a, b) {
  const norm = s => s.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  return norm(a.displayName).localeCompare(norm(b.displayName), 'ja', { numeric: true });
}

function showEmptyState() {
  setPlacingMode(false);
  pdfDoc = null;
  overlayLayer.innerHTML = '';
  stickyLayer.innerHTML = '';
  pdfStage.style.display = 'none';
  emptyGuide.style.display = 'block';
  const label = currentExam && currentDeck ? `${currentExam.name} / ${currentDeck.name}` : '';
  guideTitle.textContent = label;
  guideTargetText.textContent = label;
  fileSelect.innerHTML = '<option>PDF未選択</option>';
  fileSelect.disabled = true;
  pageSelect.innerHTML = '';
  pageSelect.disabled = true;
  prevBtn.disabled = true;
  nextBtn.disabled = true;
  addStickyBtn.disabled = true;
  fitBtn.disabled = true;
  zoomOutBtn.disabled = true;
  zoomInBtn.disabled = true;
  toggleAllBtn.disabled = true;
  clearStorageBtn.disabled = true;
  maskCountBadge.textContent = '0箇所';
}

function refreshFileSelectUI() {
  fileSelect.innerHTML = '';
  loadedFiles.forEach((item, idx) => {
    const opt = document.createElement('option');
    opt.value = idx;
    opt.textContent = item.displayName;
    fileSelect.appendChild(opt);
  });
  fileSelect.disabled = false;
  emptyGuide.style.display = 'none';
  pdfStage.style.display = 'block';
}

// --- イベント設定 ---
backToHomeBtn.addEventListener('click', () => {
  renderHome();
});

backToDecksBtn.addEventListener('click', () => {
  if (currentExam) {
    renderDeckList(currentExam);
  } else {
    renderHome();
  }
});

addStickyBtn.addEventListener('click', () => {
  if (!pdfDoc) return;
  setPlacingMode(!isPlacingSticky);
});

pdfStage.addEventListener('click', e => {
  if (!isPlacingSticky || !pdfDoc) return;
  if (e.target.closest('.user-sticky')) return;
  const rect = pdfStage.getBoundingClientRect();
  const xPct = Math.max(0, Math.min((e.clientX - rect.left) / rect.width, 0.85));
  const yPct = Math.max(0, Math.min((e.clientY - rect.top) / rect.height, 0.9));
  pendingStickyPos = { xPct, yPct };
  setPlacingMode(false);
  openStickyModal('create');
});

pdfInput.addEventListener('change', async e => {
  if (!currentExam || !currentDeck) return;
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;

  const newItems = await Promise.all(
    files.map(async f => ({
      displayName: f.name.replace(/\.pdf$/i, ''),
      buffer: await f.arrayBuffer()
    }))
  );

  const map = new Map();
  loadedFiles.forEach(item => map.set(item.displayName, item));
  newItems.forEach(item => map.set(item.displayName, {
    dbKey: makeDBKey(currentExam.id, currentDeck.id, item.displayName),
    displayName: item.displayName,
    buffer: item.buffer
  }));

  loadedFiles = Array.from(map.values()).sort(naturalSortFiles);
  await saveFilesToDB(currentExam.id, currentDeck.id, newItems);

  refreshFileSelectUI();

  isAutoFit = true;
  const firstAddedName = newItems[0].displayName;
  const openIdx = Math.max(0, loadedFiles.findIndex(x => x.displayName === firstAddedName));
  await loadChapterByIndex(openIdx, 1);
  pdfInput.value = '';
});

fileSelect.addEventListener('change', e => {
  loadChapterByIndex(parseInt(e.target.value, 10), 1);
});

prevBtn.addEventListener('click', () => {
  if (currentPage > 1) {
    currentPage--;
    renderPage(currentPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

nextBtn.addEventListener('click', () => {
  if (pdfDoc && currentPage < pdfDoc.numPages) {
    currentPage++;
    renderPage(currentPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
});

pageSelect.addEventListener('change', e => {
  currentPage = parseInt(e.target.value, 10);
  renderPage(currentPage);
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

fitBtn.addEventListener('click', () => {
  isAutoFit = true;
  renderPage(currentPage);
});

zoomInBtn.addEventListener('click', () => {
  isAutoFit = false;
  scale = Math.min(scale * 1.2, 3.0);
  renderPage(currentPage);
});

zoomOutBtn.addEventListener('click', () => {
  isAutoFit = false;
  scale = Math.max(scale * 0.8, 0.25);
  renderPage(currentPage);
});

toggleAllBtn.addEventListener('click', () => {
  allRevealed = !allRevealed;
  document.querySelectorAll('.mask-box').forEach(m => {
    m.classList.toggle('revealed', allRevealed);
  });
  document.querySelectorAll('.user-sticky.is-mask').forEach(s => {
    s.classList.toggle('masked', !allRevealed);
  });
});

clearStorageBtn.addEventListener('click', async () => {
  if (!currentExam || !currentDeck) return;
  if (!confirm(`「${currentExam.name} / ${currentDeck.name}」のPDFデータをすべて削除しますか？\n（他の教材・資格のデータは残ります）`)) return;
  await clearDeckInDB(currentExam.id, currentDeck.id);
  localStorage.removeItem(getStateKey(currentExam.id, currentDeck.id));
  loadedFiles = [];
  showEmptyState();
});

let resizeTimer = null;
window.addEventListener('resize', () => {
  if (!currentExam || !currentDeck || !pdfDoc || !isAutoFit) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    renderPage(currentPage);
  }, 200);
});

window.addEventListener('keydown', e => {
  if (!currentExam || !currentDeck || !pdfDoc) return;
  if (stickyModal.style.display === 'flex') return;
  if (e.key === 'ArrowRight' && currentPage < pdfDoc.numPages) {
    currentPage++;
    renderPage(currentPage);
  } else if (e.key === 'ArrowLeft' && currentPage > 1) {
    currentPage--;
    renderPage(currentPage);
  }
});

window.addEventListener('DOMContentLoaded', () => {
  renderHome();
});