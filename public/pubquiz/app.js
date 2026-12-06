import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://jlflfwjmtaxmnuzmupne.supabase.co";
const SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_O7FLqxVxwnsBqRMoNS-fjQ_h2jETQuO";
// Otázky i správné odpovědi jsou v databázi (pubquiz/questions.sql).
const QUIZ_SLUG = "pubquiz-pilot";
const DRAFT_KEY = `${QUIZ_SLUG}-draft`;
const DONE_KEY = `${QUIZ_SLUG}-done`;
const DIFFICULTY = ["Lehká", "Střední", "Těžká"];
const LETTERS = "ABCDEFGH";
const REMOTE_SAVE_DELAY_MS = 2000;

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

const form = document.querySelector("#quiz-form");
const nameInput = document.querySelector("#respondent-name");
const honeypotInput = document.querySelector("#website");
const quizElement = document.querySelector("#quiz");
const loadStateElement = document.querySelector("#load-state");
const submitArea = document.querySelector("#submit-area");
const submitButton = document.querySelector("#submit-button");
const statusElement = document.querySelector("#form-status");
const progressElement = document.querySelector("#progress");
const progressCount = document.querySelector("#progress-count");
const progressFill = document.querySelector("#progress-fill");
const doneElement = document.querySelector("#done");
const resultsElement = document.querySelector("#results");
const introElement = document.querySelector(".intro");

let questions = [];
let draft = loadDraft();
let confirmUnanswered = false;
let remoteDirty = false;
let remoteTimer = null;

// Úložiště může být zablokované (anonymní okno), stránka pak funguje bez něj.
function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // bez uložení konceptu
  }
}

function newDraft() {
  return { submissionId: crypto.randomUUID(), name: "", startedAt: null, answers: {} };
}

function loadDraft() {
  const saved = readStorage(DRAFT_KEY);
  return saved?.submissionId && saved.answers ? saved : newDraft();
}

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
}

// "1 200,5" -> "1200.5"; prázdné nebo nečíselné -> null
function parseEstimate(value) {
  const normalized = String(value ?? "").replace(/\s/g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(normalized) ? normalized : null;
}

// Zaškrtnuté „Nevím“ je taky odpověď, aby se na otázku neupozorňovalo jako na prázdnou.
function isAnswered(question) {
  const saved = draft.answers[question.no];
  return String(saved?.answer ?? "").trim() !== "" || Boolean(saved?.dontKnow);
}

function setStatus(message, state = "") {
  statusElement.textContent = message;
  if (state) statusElement.dataset.state = state;
  else delete statusElement.dataset.state;
}

function pluralQuestions(count) {
  if (count === 1) return "1 otázku";
  if (count < 5) return `${count} otázky`;
  return `${count} otázek`;
}

function answerHtml(question, saved) {
  const id = `q${question.no}`;

  if (question.kind === "choice") {
    const options = (question.options ?? [])
      .map((option, index) => {
        const letter = LETTERS[index];
        return `
          <label class="choice">
            <input type="radio" name="${id}-answer" value="${letter}" data-field="answer"
              ${saved.answer === letter ? "checked" : ""} />
            <span class="choice-letter">${letter}</span>
            <span class="choice-text">${escapeHtml(option)}</span>
          </label>`;
      })
      .join("");
    return `<div class="choices" role="radiogroup" aria-labelledby="${id}-prompt">${options}</div>`;
  }

  if (question.kind === "estimate") {
    return `
      <div class="estimate">
        <input id="${id}-answer" class="answer" type="text" inputmode="decimal" autocomplete="off"
          maxlength="30" placeholder="Tvůj odhad, třeba 1200" data-field="answer"
          aria-labelledby="${id}-prompt" value="${escapeHtml(saved.answer)}" />
        ${question.unit ? `<span class="unit">${escapeHtml(question.unit)}</span>` : ""}
      </div>`;
  }

  return `
    <input id="${id}-answer" class="answer" type="text" autocomplete="off" maxlength="200"
      placeholder="Odpověď" data-field="answer" aria-labelledby="${id}-prompt"
      value="${escapeHtml(saved.answer)}" />`;
}

function feedbackHtml(question, saved) {
  const id = `q${question.no}`;
  const difficulty = DIFFICULTY.map(
    (label, index) => `
      <label class="segment">
        <input type="radio" name="${id}-difficulty" value="${index + 1}" data-field="difficulty"
          ${saved.difficulty === index + 1 ? "checked" : ""} />
        <span>${label}</span>
      </label>`,
  ).join("");

  // U tipovačky se hádá vždycky a obtížnost ukáže přesnost odhadů,
  // proto tam obtížnost, "nevím" ani "hádal/a jsem" není.
  const ratings =
    question.kind === "estimate"
      ? ""
      : `<div class="segments" role="radiogroup" aria-label="Obtížnost otázky ${question.label}">
          <span aria-hidden="true">Obtížnost</span>
          <span class="segments-group">${difficulty}</span>
        </div>
        <label class="flag"><input type="checkbox" data-field="dontKnow" ${saved.dontKnow ? "checked" : ""} /> Nevím</label>
        <label class="flag"><input type="checkbox" data-field="guessed" ${saved.guessed ? "checked" : ""} /> Hádal/a jsem</label>`;

  return `
    <div class="feedback">
      ${ratings}
      <label class="flag"><input type="checkbox" data-field="unclear" ${saved.unclear ? "checked" : ""} /> Nejasné zadání</label>
      <details class="comment" ${saved.comment ? "open" : ""}>
        <summary>Komentář</summary>
        <textarea rows="2" maxlength="1000" data-field="comment"
          aria-label="Komentář k otázce ${question.label}"
          placeholder="Co tě na otázce zarazilo?">${escapeHtml(saved.comment)}</textarea>
      </details>
    </div>`;
}

// Obrázek a písnička ze Suna se ukážou rovnou, ostatní se otevře v nové záložce.
function mediaHtml(url) {
  if (!/^https:\/\//.test(url ?? "")) return "";
  if (/^https:\/\/suno\.com\/embed\/[\w-]+$/.test(url)) {
    return `<iframe class="media-embed" src="${escapeHtml(url)}" title="Ukázka k otázce"
      loading="lazy" allow="autoplay; encrypted-media" referrerpolicy="no-referrer-when-downgrade"></iframe>`;
  }
  if (/\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i.test(url)) {
    return `<img class="media-image" src="${escapeHtml(url)}" alt="Obrázek k otázce" loading="lazy" />`;
  }
  return `<a class="media-link" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">Přehrát ukázku ↗</a>`;
}

function questionHtml(question, index) {
  const saved = draft.answers[question.no] ?? {};
  const tag = question.kind === "estimate" ? `<span class="tag">Tipovačka</span>` : "";
  return `
    <li class="question${isAnswered(question) ? " is-answered" : ""}" data-no="${question.no}">
      <span class="q-no" aria-hidden="true">${index}</span>
      <div class="q-body">
        <p class="prompt" id="q${question.no}-prompt">${tag}${escapeHtml(question.prompt)}</p>
        ${mediaHtml(question.media)}
        ${answerHtml(question, saved)}
        ${feedbackHtml(question, saved)}
      </div>
    </li>`;
}

// Otázky jdou v pořadí; každé nové téma začíná novou sekci.
function renderQuiz() {
  const rounds = groupByTopic(questions);

  rounds.forEach((round, roundIndex) =>
    round.items.forEach((question, index) => {
      question.label = `${roundIndex + 1}.${index + 1}`;
    }),
  );

  quizElement.innerHTML = rounds
    .map(
      (round, roundIndex) => `
        <section class="round" aria-labelledby="round-${roundIndex}">
          <header class="round-head">
            <span class="round-no">Téma ${roundIndex + 1}</span>
            <h2 id="round-${roundIndex}">${escapeHtml(round.topic)}</h2>
          </header>
          <ol class="questions">
            ${round.items.map((question, index) => questionHtml(question, index + 1)).join("")}
          </ol>
        </section>`,
    )
    .join("");
}

function updateProgress() {
  const answered = questions.filter(isAnswered).length;
  progressCount.textContent = `${answered} / ${questions.length}`;
  progressFill.style.width = `${questions.length ? (answered / questions.length) * 100 : 0}%`;
}

function saveDraft() {
  draft.startedAt ??= Date.now();
  confirmUnanswered = false;
  submitButton.textContent = "Odeslat odpovědi";
  writeStorage(DRAFT_KEY, draft);
  updateProgress();

  remoteDirty = true;
  clearTimeout(remoteTimer);
  remoteTimer = setTimeout(saveRemoteDraft, REMOTE_SAVE_DELAY_MS);
}

function durationSeconds() {
  return draft.startedAt ? Math.round((Date.now() - draft.startedAt) / 1000) : null;
}

// onlyTouched: do průběžného uložení jen otázky, na které už člověk sáhl.
function buildAnswers(onlyTouched) {
  return questions
    .filter((question) => !onlyTouched || draft.answers[question.no])
    .map((question) => {
      const saved = draft.answers[question.no] ?? {};
      const answer =
        question.kind === "estimate"
          ? (parseEstimate(saved.answer) ?? "")
          : String(saved.answer ?? "").trim();
      return {
        no: question.no,
        answer,
        difficulty: question.kind !== "estimate" ? (saved.difficulty ?? null) : null,
        dont_know: question.kind !== "estimate" && Boolean(saved.dontKnow),
        guessed: question.kind !== "estimate" && Boolean(saved.guessed),
        unclear: Boolean(saved.unclear),
        comment: String(saved.comment ?? "").trim(),
      };
    });
}

// Rozpracované odpovědi se ukládají i do databáze, aby nezmizely, když někdo
// stránku zavře bez odeslání. keepalive nechá uložení doběhnout i při zavírání.
function saveRemoteDraft(keepalive = false) {
  clearTimeout(remoteTimer);
  if (!remoteDirty || !questions.length) return;
  remoteDirty = false;

  fetch(`${SUPABASE_URL}/rest/v1/rpc/save_quiz_draft`, {
    method: "POST",
    keepalive,
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      submission_id: draft.submissionId,
      target_quiz_slug: QUIZ_SLUG,
      respondent_name: draft.name,
      duration_seconds: durationSeconds(),
      answers: buildAnswers(true),
    }),
  })
    .then((response) => {
      if (!response.ok) remoteDirty = true;
    })
    .catch(() => {
      remoteDirty = true;
    });
}

function onFieldChange(event) {
  const field = event.target.dataset.field;
  const item = event.target.closest("[data-no]");
  if (!field || !item) return;

  const entry = (draft.answers[item.dataset.no] ??= {});
  if (event.target.type === "checkbox") entry[field] = event.target.checked;
  else if (field === "difficulty") entry[field] = Number(event.target.value);
  else entry[field] = event.target.value;

  if (field === "answer" || field === "dontKnow") {
    item.classList.toggle("is-answered", isAnswered({ no: item.dataset.no }));
  }
  saveDraft();
}

function showDone() {
  introElement.hidden = true;
  form.hidden = true;
  progressElement.hidden = true;
  doneElement.hidden = false;
  doneElement.focus();
  window.scrollTo({ top: 0 });
}

function groupByTopic(items) {
  const rounds = [];
  for (const item of items) {
    const round = rounds.at(-1);
    if (round && round.topic === item.topic) round.items.push(item);
    else rounds.push({ topic: item.topic, items: [item] });
  }
  return rounds;
}

// ✓ jen u automaticky uznané odpovědi; ✗ jen u ABCD, kde je to jisté.
// Otevřené odpovědi ještě procházíme ručně a tipovačku vyhrává nejbližší odhad.
function resultHtml(item, index) {
  const optionText = (letter) => {
    const option = item.options?.[LETTERS.indexOf(letter)];
    return option ? `${letter}) ${option}` : letter;
  };
  const yours = item.answer
    ? item.kind === "choice" ? optionText(item.answer) : item.answer
    : item.dontKnow ? "Nevím" : "";
  const state = item.correct ? "is-right" : item.kind === "choice" && item.answer ? "is-wrong" : "";
  const mark = { "is-right": " ✓", "is-wrong": " ✗" }[state] ?? "";
  return `
    <li class="question result ${state}">
      <span class="q-no" aria-hidden="true">${index}</span>
      <div class="q-body">
        <p class="prompt">${item.kind === "estimate" ? `<span class="tag">Tipovačka</span>` : ""}${escapeHtml(item.prompt)}</p>
        <dl class="result-lines">
          <div>
            <dt>Tvoje odpověď</dt>
            <dd>${yours ? escapeHtml(yours) : `<span class="muted">nevyplněno</span>`}<span class="result-mark">${mark}</span></dd>
          </div>
          <div>
            <dt>Správně</dt>
            <dd class="result-key">${escapeHtml(item.key ?? "")}</dd>
          </div>
        </dl>
      </div>
    </li>`;
}

async function loadResults(submissionId) {
  resultsElement.hidden = false;
  resultsElement.innerHTML = `<p class="load-state">Načítám správné odpovědi…</p>`;

  const { data, error } = await supabase.rpc("get_quiz_results", { target_submission: submissionId });
  if (error || !Array.isArray(data)) {
    console.error("Failed to load results:", error);
    resultsElement.innerHTML = `<p class="load-state" data-state="error">Správné odpovědi se nepodařilo načíst. Zkus prosím obnovit stránku.</p>`;
    return;
  }

  resultsElement.innerHTML = `
    <p class="results-note">✓ znamená, že odpověď prošla automatickou kontrolou. Otevřené odpovědi
      ještě projdeme ručně, takže se počítá i správná odpověď napsaná jinak.</p>
    ${groupByTopic(data)
      .map(
        (round, roundIndex) => `
        <section class="round" aria-labelledby="result-round-${roundIndex}">
          <header class="round-head">
            <span class="round-no">Téma ${roundIndex + 1}</span>
            <h2 id="result-round-${roundIndex}">${escapeHtml(round.topic)}</h2>
          </header>
          <ol class="questions">${round.items.map((item, index) => resultHtml(item, index + 1)).join("")}</ol>
        </section>`,
      )
      .join("")}`;
}

async function loadQuestions() {
  const { data, error } = await supabase.rpc("get_quiz_questions", {
    target_quiz_slug: QUIZ_SLUG,
  });

  if (error) {
    console.error("Failed to load questions:", error);
    loadStateElement.textContent = "Otázky se nepodařilo načíst. Zkus prosím obnovit stránku.";
    loadStateElement.dataset.state = "error";
    return;
  }

  if (!Array.isArray(data) || data.length === 0) {
    loadStateElement.textContent = "Otázky ještě nejsou připravené. Zkus to prosím později.";
    return;
  }

  questions = data;
  renderQuiz();
  updateProgress();
  progressElement.hidden = false;
  submitArea.hidden = false;
}

nameInput.value = draft.name;
nameInput.addEventListener("input", () => {
  draft.name = nameInput.value;
  saveDraft();
});
quizElement.addEventListener("input", onFieldChange);
quizElement.addEventListener("change", onFieldChange);

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  if (honeypotInput.value.trim()) {
    setStatus("Formulář nebylo možné odeslat.", "error");
    return;
  }

  const name = draft.name.replace(/\s+/g, " ").trim();
  if (!name) {
    setStatus("Vyplň prosím nahoře jméno nebo přezdívku.", "error");
    nameInput.focus();
    return;
  }

  const badEstimate = questions.find(
    (question) =>
      question.kind === "estimate" &&
      isAnswered(question) &&
      parseEstimate(draft.answers[question.no].answer) === null,
  );
  if (badEstimate) {
    setStatus(`U otázky ${badEstimate.label} napiš odhad jako číslo, třeba 1200.`, "error");
    document.querySelector(`#q${badEstimate.no}-answer`)?.focus();
    return;
  }

  const unanswered = questions.filter((question) => !isAnswered(question)).length;
  if (unanswered && !confirmUnanswered) {
    confirmUnanswered = true;
    setStatus(
      `Ještě jsi nevyplnil/a ${pluralQuestions(unanswered)}. Nevadí, i prázdná odpověď nám pomůže. Pro odeslání klikni ještě jednou.`,
    );
    submitButton.textContent = "Odeslat i tak";
    return;
  }

  const answers = buildAnswers(false);

  submitButton.disabled = true;
  submitButton.textContent = "Odesílám…";
  setStatus("");

  try {
    // Stejné submissionId při opakovaném pokusu nevytvoří duplikát.
    const { error } = await supabase.rpc("submit_quiz", {
      submission_id: draft.submissionId,
      target_quiz_slug: QUIZ_SLUG,
      respondent_name: name,
      duration_seconds: durationSeconds(),
      answers,
    });

    if (error) {
      console.error("Submit failed:", error);
      setStatus("Odpovědi se nepodařilo odeslat. Zůstaly uložené v prohlížeči, zkus to prosím za chvíli znovu.", "error");
      return;
    }

    remoteDirty = false;
    clearTimeout(remoteTimer);
    // Pro načtení správných odpovědí i po obnovení stránky.
    writeStorage(DONE_KEY, draft.submissionId);
    writeStorage(DRAFT_KEY, null);
    showDone();
    void loadResults(draft.submissionId);
  } catch (error) {
    console.error("Unexpected submit failure:", error);
    setStatus("Nepodařilo se připojit k serveru. Odpovědi zůstaly uložené, zkus to prosím znovu.", "error");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = confirmUnanswered ? "Odeslat i tak" : "Odeslat odpovědi";
  }
});

addEventListener("pagehide", () => saveRemoteDraft(true));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveRemoteDraft(true);
});

// Admin přehled se načte až po kliknutí, běžní respondenti jeho kód nestahují.
document.querySelector("#admin-open").addEventListener("click", async () => {
  const { openAdmin } = await import("./admin.js");
  openAdmin({ supabase, quizSlug: QUIZ_SLUG, escapeHtml });
});

document.querySelector("#restart").addEventListener("click", () => {
  writeStorage(DONE_KEY, null);
  writeStorage(DRAFT_KEY, null);
  location.reload();
});

const doneSubmission = readStorage(DONE_KEY);
if (doneSubmission) {
  showDone();
  // Kdo odeslal před zavedením přehledu, má uložené jen true a odpovědi neuvidí.
  if (typeof doneSubmission === "string") void loadResults(doneSubmission);
} else {
  void loadQuestions();
}
