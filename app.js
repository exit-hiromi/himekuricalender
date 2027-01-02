import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  runTransaction,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const STORAGE_KEYS = {
  lastDate: "himekuri_diary_last_date_v1",
  normalIndex: "himekuri_diary_normal_index_v1",
  history: "himekuri_diary_history_v1",
};

const firebaseConfig = {
  apiKey: "AIzaSyB2q3k4-Lz1bmQfSoq2pakPKvon4TdGkos",
  authDomain: "himekuri-app-c147f.firebaseapp.com",
  projectId: "himekuri-app-c147f",
  storageBucket: "himekuri-app-c147f.firebasestorage.app",
  messagingSenderId: "628250705906",
  appId: "1:628250705906:web:9c0bb631c944f8d4e5356b",
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);
const provider = new GoogleAuthProvider();
const sharedDocRef = doc(db, "himekuriState", "shared");
const diaryTextDocRef = doc(db, "himekuriState", "diaryText");

const state = {
  himekuri: { interrupts: [], normal: [] },
  diary: { categories: [], entries: [] },
  diaryTextEntries: {},
  diaryTextLoaded: false,
  editingTarget: null,
  currentDate: "",
  normalIndex: 0,
  normalHistory: {},
  user: null,
  cloudLoaded: false,
};

function formatDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDate(str) {
  const [y, m, d] = str.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function addDays(dateStr, deltaDays) {
  const dt = parseDate(dateStr);
  dt.setDate(dt.getDate() + deltaDays);
  return formatDate(dt);
}

function formatWeekdayJa(dateStr) {
  const days = ["日", "月", "火", "水", "木", "金", "土"];
  return days[parseDate(dateStr).getDay()];
}

function findActiveInterrupt(targetDateStr) {
  const list = state.himekuri.interrupts || [];
  // 同じ日付が複数ある場合は後ろ（新しい記載）を優先
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].date === targetDateStr) {
      return list[i];
    }
  }
  return null;
}

function loadStorage() {
  const today = formatDate(new Date());
  state.currentDate = localStorage.getItem(STORAGE_KEYS.lastDate) || today;
  state.normalIndex = Number(localStorage.getItem(STORAGE_KEYS.normalIndex) || "0") || 0;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.history);
    const parsed = raw ? JSON.parse(raw) : {};
    state.normalHistory = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    state.normalHistory = {};
  }
}

function saveStorage() {
  localStorage.setItem(STORAGE_KEYS.lastDate, state.currentDate);
  localStorage.setItem(STORAGE_KEYS.normalIndex, String(state.normalIndex));
  const cutoff = addDays(formatDate(new Date()), -365);
  for (const key of Object.keys(state.normalHistory)) {
    if (key < cutoff) {
      delete state.normalHistory[key];
    }
  }
  localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(state.normalHistory));
}

async function loadSharedStateFromCloud() {
  const snap = await getDoc(sharedDocRef);
  if (snap.exists()) {
    const data = snap.data() || {};
    if (data.history && typeof data.history === "object") {
      state.normalHistory = { ...state.normalHistory, ...data.history };
    }
    if (typeof data.normalIndex === "number" && Number.isFinite(data.normalIndex)) {
      state.normalIndex = data.normalIndex;
    }
  }
  state.cloudLoaded = true;
  saveStorage();
}

async function saveSharedStateToCloud() {
  if (!state.user || !state.cloudLoaded) return;
  const localHistory = { ...state.normalHistory };
  const localIndex = state.normalIndex;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(sharedDocRef);
    const remote = snap.exists() ? snap.data() || {} : {};
    const mergedHistory = {
      ...(remote.history && typeof remote.history === "object" ? remote.history : {}),
      ...localHistory,
    };
    tx.set(
      sharedDocRef,
      { history: mergedHistory, normalIndex: localIndex },
      { merge: true }
    );
  });
}

async function loadDiaryTextFromCloud() {
  const snap = await getDoc(diaryTextDocRef);
  if (snap.exists()) {
    const data = snap.data() || {};
    state.diaryTextEntries =
      data.entries && typeof data.entries === "object" ? data.entries : {};
  } else {
    state.diaryTextEntries = {};
  }
  state.diaryTextLoaded = true;
}

async function saveDiaryTextEntryToCloud(dateStr, categoryId, textValue) {
  if (!state.user) throw new Error("ログインが必要です");
  const trimmed = String(textValue ?? "").trim();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(diaryTextDocRef);
    const remote = snap.exists() ? snap.data() || {} : {};
    const nextEntries = {
      ...(remote.entries && typeof remote.entries === "object" ? remote.entries : {}),
    };
    const dayMap = { ...(nextEntries[dateStr] && typeof nextEntries[dateStr] === "object" ? nextEntries[dateStr] : {}) };
    if (trimmed) {
      dayMap[categoryId] = trimmed;
      nextEntries[dateStr] = dayMap;
    } else {
      delete dayMap[categoryId];
      if (Object.keys(dayMap).length === 0) delete nextEntries[dateStr];
      else nextEntries[dateStr] = dayMap;
    }
    tx.set(diaryTextDocRef, { entries: nextEntries }, { merge: true });
    state.diaryTextEntries = nextEntries;
  });
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}

function resolveHimekuriForDate(dateStr, deltaDays = 0) {
  const interrupt = findActiveInterrupt(dateStr);
  if (interrupt) {
    return { item: interrupt, isInterrupt: true };
  }

  const normalList = state.himekuri.normal || [];
  if (normalList.length === 0) {
    return { item: { image: "", comment: "通常データがありません" }, isInterrupt: false };
  }

  const normalizeIdx = (rawIdx) => {
    const num = Number(rawIdx);
    if (!Number.isFinite(num)) return 0;
    return ((num % normalList.length) + normalList.length) % normalList.length;
  };

  if (Object.prototype.hasOwnProperty.call(state.normalHistory, dateStr)) {
    const safeIdx = normalizeIdx(state.normalHistory[dateStr]);
    return { item: normalList[safeIdx], isInterrupt: false };
  }

  const historyKeys = Object.keys(state.normalHistory).sort();
  if (historyKeys.length > 0) {
    const minKey = historyKeys[0];
    const maxKey = historyKeys[historyKeys.length - 1];

    // 履歴の最小日より前（または途中の未記録日）は最古履歴で固定し、履歴へ保存しない
    if (dateStr < minKey || dateStr < maxKey) {
      const safeIdx = normalizeIdx(state.normalHistory[minKey]);
      return { item: normalList[safeIdx], isInterrupt: false };
    }
  } else if (deltaDays < 0) {
    // 履歴が空のまま戻った場合は 0 で固定し、履歴へ保存しない
  return { item: normalList[0], isInterrupt: false };
  }

  // 履歴が空の初回/前進、または履歴の最大日より後へ進んだ場合のみ新規採番して保存
  const idx = normalizeIdx(state.normalIndex);
  state.normalHistory[dateStr] = idx;
  state.normalIndex = (idx + 1) % normalList.length;
  return { item: normalList[idx], isInterrupt: false };
}

function renderHimekuri(dateStr, deltaDays = 0) {
  const { item, isInterrupt } = resolveHimekuriForDate(dateStr, deltaDays);
  const img = document.getElementById("himekuriImg");
  const comment = document.getElementById("himekuriComment");

//  const badge = document.getElementById("modeBadge");
//  badge.textContent = isInterrupt ? "割り込み" : "通常";
//  badge.classList.toggle("is-interrupt", isInterrupt);

  if (item.image) {
    img.src = item.image;
    img.alt = item.comment || "日めくり写真";
  } else {
    img.removeAttribute("src");
  }
  comment.textContent = item.comment || "";
}

function renderDiary(dateStr) {
  const container = document.getElementById("diaryCategories");
  container.innerHTML = "";

  const targetDate = parseDate(dateStr);
  const targetYear = targetDate.getFullYear();
  const mmdd = dateStr.slice(5); // "MM-DD"

  const categories = state.diary.categories || [];
  const entries = state.diary.entries || [];

  categories.forEach((cat) => {
    const card = document.createElement("article");
    card.className = "category-card";

    const title = document.createElement("h2");
    title.className = "category-title";
    title.textContent = cat.label;
    card.appendChild(title);

    const list = document.createElement("div");
    list.className = "year-list";

    for (let offset = 0; offset < 5; offset += 1) {
      const y = targetYear - offset;
      const keyDate = `${y}-${mmdd}`;
      const hit = entries.find((e) => e.category === cat.id && e.date === keyDate);

      const row = document.createElement("div");
      row.className = "year-row";

      const yearLabel = document.createElement("div");
      yearLabel.className = "year-label";
      yearLabel.textContent = `${y}年`;
      row.appendChild(yearLabel);

      const body = document.createElement("div");

      if (cat.type === "photo") {
        if (!hit) {
          const empty = document.createElement("span");
          empty.className = "empty-note";
          empty.textContent = "記録なし";
          body.appendChild(empty);
        } else {
        const wrap = document.createElement("div");
        wrap.className = "entry-photo-wrap";
        if (hit.image) {
          const img = document.createElement("img");
          img.src = hit.image;
          img.alt = hit.comment || `${y}年 ${cat.label}`;
          wrap.appendChild(img);
        }
        const p = document.createElement("p");
        p.className = "entry-comment";
        p.textContent = hit.comment || "";
        wrap.appendChild(p);
        body.appendChild(wrap);
        }
      } else {
        const cloudText = state.diaryTextEntries?.[keyDate]?.[cat.id];
        const displayText = typeof cloudText === "string" ? cloudText : "";
        const p = document.createElement("p");
        p.className = "entry-comment";
        p.textContent = displayText || "記録なし";
        p.dataset.editable = "true";
        p.addEventListener("click", () => openDiaryEditDialog(keyDate, cat, displayText));
        body.appendChild(p);
      }

      row.appendChild(body);
      list.appendChild(row);
    }

    card.appendChild(list);
    container.appendChild(card);
  });
}

function openDiaryEditDialog(dateStr, cat, currentText) {
  if (!state.user) {
    alert("編集するにはログインしてください");
    return;
  }
  const dialog = document.getElementById("diaryEditDialog");
  const meta = document.getElementById("diaryEditMeta");
  const input = document.getElementById("diaryEditInput");
  if (!dialog || !meta || !input) return;
  state.editingTarget = { dateStr, categoryId: cat.id };
  meta.textContent = `${dateStr} / ${cat.label}`;
  input.value = currentText || "";
  dialog.showModal();
  input.focus();
}

function render(deltaDays = 0) {
  document.getElementById("currentDateLabel").textContent = 
    `${state.currentDate}（${formatWeekdayJa(state.currentDate)}）`;
  renderHimekuri(state.currentDate, deltaDays);
  renderDiary(state.currentDate);
  saveStorage();
}

function moveDate(deltaDays) {
  state.currentDate = addDays(state.currentDate, deltaDays);
  render(deltaDays);
  saveSharedStateToCloud().catch((err) => {
    console.warn("Cloud sync failed:", err);
  });
}

function setupControls() {
  document.getElementById("prevBtn").addEventListener("click", () => moveDate(-1));
  document.getElementById("nextBtn").addEventListener("click", () => moveDate(1));
  document.getElementById("authBtn").addEventListener("click", async () => {
    if (state.user) {
      await signOut(auth);
    } else {
      await signInWithPopup(auth, provider);
    }
  });

  const editForm = document.getElementById("diaryEditForm");
  const editDialog = document.getElementById("diaryEditDialog");
  const cancelBtn = document.getElementById("diaryEditCancelBtn");
  cancelBtn?.addEventListener("click", () => editDialog?.close());
  editForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.editingTarget) return;
    const { dateStr, categoryId } = state.editingTarget;
    const val = document.getElementById("diaryEditInput")?.value ?? "";
    try {
      await saveDiaryTextEntryToCloud(dateStr, categoryId, val);
      editDialog?.close();
      renderDiary(state.currentDate);
    } catch (err) {
      console.warn("Diary text save failed:", err);
      alert(`保存に失敗しました: ${err.message}`);
    }
  });

  const swipeArea = document.getElementById("swipeArea");
  let startX = 0;
  let startY = 0;

  swipeArea.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
  }, { passive: true });

  swipeArea.addEventListener("touchend", (e) => {
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      moveDate(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
}

async function init() {
  loadStorage();
  setupControls();

  const [himekuri, diary] = await Promise.all([
    fetchJson("./data/himekuri.json"),
    fetchJson("./data/diary.json"),
  ]);
  state.himekuri = himekuri;
  state.diary = diary;

  render(false);

  onAuthStateChanged(auth, async (user) => {
    state.user = user;
    const authBtn = document.getElementById("authBtn");
    if (authBtn) authBtn.textContent = user ? "ログアウト" : "ログイン";
    if (user) {
      try {
        await loadSharedStateFromCloud();
        await loadDiaryTextFromCloud();
        render(0);
        await saveSharedStateToCloud();
      } catch (err) {
        document.getElementById("himekuriComment").textContent = `同期エラー: ${err.message}`;
      }
    } else {
      state.diaryTextEntries = {};
      state.diaryTextLoaded = false;
      renderDiary(state.currentDate);
    }
  });
  
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

init().catch((err) => {
  document.getElementById("himekuriComment").textContent = `読み込みエラー: ${err.message}`;
});