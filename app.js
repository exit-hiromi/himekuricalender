const STORAGE_KEYS = {
  lastDate: "himekuri_diary_last_date_v1",
  normalIndex: "himekuri_diary_normal_index_v1",
  dateIndexMap: "himekuri_diary_date_index_map_v1",
};

const state = {
  himekuri: { interrupts: [], normal: [] },
  diary: { categories: [], entries: [] },
  currentDate: "",
  normalIndex: 0,
  dateIndexMap: {},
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

function isInterruptActive(itemDateStr, targetDateStr) {
  if (!itemDateStr) return false;
  const start = parseDate(itemDateStr);
  const target = parseDate(targetDateStr);
  const expires = new Date(start.getFullYear() + 1, start.getMonth(), start.getDate());
  return target >= start && target < expires;
}

function findActiveInterrupt(targetDateStr) {
  const list = state.himekuri.interrupts || [];
  // 新しい日付指定を優先するため後ろから探す
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (isInterruptActive(list[i].date, targetDateStr)) {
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
    state.dateIndexMap = JSON.parse(localStorage.getItem(STORAGE_KEYS.dateIndexMap) || "{}");
  } catch {
    state.dateIndexMap = {};
  }
}

function saveStorage() {
  localStorage.setItem(STORAGE_KEYS.lastDate, state.currentDate);
  localStorage.setItem(STORAGE_KEYS.normalIndex, String(state.normalIndex));
  localStorage.setItem(STORAGE_KEYS.dateIndexMap, JSON.stringify(state.dateIndexMap));
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}

function resolveHimekuriForDate(dateStr, advanceIfNormal) {
  const interrupt = findActiveInterrupt(dateStr);
  if (interrupt) {
    return { item: interrupt, isInterrupt: true };
  }

  const normalList = state.himekuri.normal || [];
  if (normalList.length === 0) {
    return { item: { image: "", comment: "通常データがありません" }, isInterrupt: false };
  }

  if (Object.prototype.hasOwnProperty.call(state.dateIndexMap, dateStr)) {
    const idx = state.dateIndexMap[dateStr] % normalList.length;
    return { item: normalList[idx], isInterrupt: false };
  }

  const idx = advanceIfNormal
    ? state.normalIndex % normalList.length
    : state.normalIndex % normalList.length;
  state.dateIndexMap[dateStr] = idx;
  if (advanceIfNormal) {
    state.normalIndex = (idx + 1) % normalList.length;
  }
  return { item: normalList[idx], isInterrupt: false };
}

function renderHimekuri(dateStr, advanceIfNormal) {
  const { item, isInterrupt } = resolveHimekuriForDate(dateStr, advanceIfNormal);
  const badge = document.getElementById("modeBadge");
  const img = document.getElementById("himekuriImg");
  const comment = document.getElementById("himekuriComment");

  badge.textContent = isInterrupt ? "割り込み" : "通常";
  badge.classList.toggle("is-interrupt", isInterrupt);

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
      if (!hit) {
        const empty = document.createElement("span");
        empty.className = "empty-note";
        empty.textContent = "記録なし";
        body.appendChild(empty);
      } else if (cat.type === "photo") {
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
      } else {
        const p = document.createElement("p");
        p.className = "entry-comment";
        p.textContent = hit.comment || "";
        body.appendChild(p);
      }

      row.appendChild(body);
      list.appendChild(row);
    }

    card.appendChild(list);
    container.appendChild(card);
  });
}

function render(advanceIfNormal) {
  document.getElementById("currentDateLabel").textContent = state.currentDate;
  renderHimekuri(state.currentDate, advanceIfNormal);
  renderDiary(state.currentDate);
  saveStorage();
}

function moveDate(deltaDays) {
  state.currentDate = addDays(state.currentDate, deltaDays);
  render(true);
}

function setupControls() {
  document.getElementById("prevBtn").addEventListener("click", () => moveDate(-1));
  document.getElementById("nextBtn").addEventListener("click", () => moveDate(1));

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

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

init().catch((err) => {
  document.getElementById("himekuriComment").textContent = `読み込みエラー: ${err.message}`;
});