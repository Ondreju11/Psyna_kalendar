// Admin přehled pilotáže. Heslo ověřuje databáze (get_quiz_admin), stránka ho nezná.
const PASSWORD_KEY = "pubquiz-admin-password";
const DIFFICULTY = ["", "lehká", "střední", "těžká"];

const dialog = document.querySelector("#admin-login");
const loginForm = document.querySelector("#admin-login-form");
const passwordInput = document.querySelector("#admin-password");
const loginStatus = document.querySelector("#admin-login-status");
const loginButton = document.querySelector("#admin-login-button");
const adminElement = document.querySelector("#admin");

let ctx;

function readPassword() {
  try {
    return sessionStorage.getItem(PASSWORD_KEY);
  } catch {
    return null;
  }
}

function writePassword(value) {
  try {
    if (value) sessionStorage.setItem(PASSWORD_KEY, value);
    else sessionStorage.removeItem(PASSWORD_KEY);
  } catch {
    // heslo se zadá znovu
  }
}

async function fetchAdmin(password) {
  const { data, error } = await ctx.supabase.rpc("get_quiz_admin", {
    target_quiz_slug: ctx.quizSlug,
    admin_password: password,
  });
  if (error) throw error;
  return data;
}

export async function openAdmin(context) {
  ctx = context;
  const saved = readPassword();
  if (saved) {
    try {
      show(await fetchAdmin(saved));
      return;
    } catch {
      writePassword(null);
    }
  }
  passwordInput.value = "";
  loginStatus.textContent = "";
  dialog.showModal();
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const password = passwordInput.value;
  loginButton.disabled = true;
  loginStatus.textContent = "Ověřuji…";
  delete loginStatus.dataset.state;
  try {
    const data = await fetchAdmin(password);
    writePassword(password);
    dialog.close();
    show(data);
  } catch (error) {
    loginStatus.textContent =
      error?.message === "INVALID_PASSWORD"
        ? "Špatné heslo."
        : "Nepodařilo se připojit k databázi. Zkus to prosím znovu.";
    loginStatus.dataset.state = "error";
    passwordInput.select();
  } finally {
    loginButton.disabled = false;
  }
});

document.querySelector("#admin-cancel").addEventListener("click", () => dialog.close());

adminElement.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  const action = button?.dataset.action;
  if (action === "refresh") {
    button.disabled = true;
    try {
      show(await fetchAdmin(readPassword()));
    } catch {
      button.disabled = false;
      button.textContent = "Obnovení se nepovedlo, zkusit znovu";
    }
    return;
  }
  if (action === "logout") writePassword(null);
  if (action === "close" || action === "logout") {
    document.body.classList.remove("is-admin");
    adminElement.hidden = true;
    window.scrollTo({ top: 0 });
  }
});

function show(data) {
  adminElement.innerHTML = render(data);
  adminElement.hidden = false;
  document.body.classList.add("is-admin");
  window.scrollTo({ top: 0 });
}

const number = (value, digits = 1) =>
  value === null || value === undefined
    ? "–"
    : Number(value).toLocaleString("cs-CZ", { maximumFractionDigits: digits });

const time = (value) =>
  new Date(value).toLocaleString("cs-CZ", {
    day: "numeric",
    month: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

function render({ questions, respondents, answers }) {
  const e = ctx.escapeHtml;

  // Stejné číslování jako na stránce: téma.otázka
  let topicIndex = 0;
  let questionIndex = 0;
  let previousTopic = null;
  for (const question of questions) {
    if (question.topic !== previousTopic) {
      topicIndex += 1;
      questionIndex = 0;
      previousTopic = question.topic;
    }
    questionIndex += 1;
    question.label = `${topicIndex}.${questionIndex}`;
  }
  const labels = Object.fromEntries(questions.map((question) => [question.no, question.label]));

  const answersByNo = {};
  for (const answer of answers) (answersByNo[answer.no] ??= []).push(answer);

  const submitted = respondents.filter((respondent) => respondent.submitted);
  const drafts = respondents.length - submitted.length;
  const minutes = submitted.map((respondent) => respondent.minutes).filter((value) => value !== null);
  const averageMinutes = minutes.length
    ? minutes.reduce((sum, value) => sum + Number(value), 0) / minutes.length
    : null;

  const nameCell = (row) =>
    `${e(row.name)}${row.submitted ? "" : ` <span class="muted">(rozpracované)</span>`}`;

  // Upozornění, až odpoví aspoň tři lidé.
  const warnings = (question) => {
    if (question.rows < 3) return "";
    const tags = [];
    if (question.successPct >= 90) tags.push("moc lehká");
    if (question.successPct <= 10) tags.push("moc těžká");
    if (question.unclear / question.rows >= 0.25) tags.push("nejasná");
    return tags.map((tag) => `<span class="tag is-warn">${tag}</span>`).join("");
  };

  const answerRows = (question) => {
    const rows = answersByNo[question.no] ?? [];
    if (!rows.length) return `<p class="muted">Zatím nikdo neodpověděl.</p>`;
    return `
      <div class="table-wrap">
        <table>
          <thead><tr><th>Kdo</th><th>Odpověď</th><th>Správně</th>
            ${question.kind === "estimate" ? "<th>Odchylka</th>" : "<th>Obtížnost</th>"}
            <th>Příznaky</th><th>Komentář</th></tr></thead>
          <tbody>
            ${rows
              .map(
                (row) => `
              <tr>
                <td>${nameCell(row)}</td>
                <td>${row.answer ? e(row.answer) : `<span class="muted">nevyplněno</span>`}</td>
                <td>${row.answer ? (row.correct ? `<span class="is-correct">ano</span>` : "ne") : ""}</td>
                <td class="num">${
                  question.kind === "estimate"
                    ? row.deviation === null
                      ? ""
                      : number(row.deviation, 2)
                    : (DIFFICULTY[row.difficulty] ?? "")
                }</td>
                <td>${[row.dontKnow && "neví", row.guessed && "hádal/a", row.unclear && "nejasné"].filter(Boolean).join(", ")}</td>
                <td>${e(row.comment ?? "")}</td>
              </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  };

  const topics = [];
  for (const question of questions) {
    const topic = topics.at(-1);
    if (topic && topic.name === question.topic) topic.items.push(question);
    else topics.push({ name: question.topic, items: [question] });
  }

  const questionList = topics
    .map(
      (topic) => `
      <h3 class="topic-title">${e(topic.name)}</h3>
      ${topic.items
        .map(
          (question) => `
        <details class="q-stat">
          <summary>
            <span class="q-stat-label">${question.label}</span>
            <span class="q-stat-prompt">${question.kind === "estimate" ? `<span class="tag">Tipovačka</span>` : ""}${warnings(question)}${e(question.prompt)}</span>
            <span class="q-stat-key">Správně: ${e(question.key ?? "–")}</span>
            <span class="q-stat-meta">
              <span>úspěšnost ${question.rows ? `${number(question.successPct, 0)} % (${question.correct}/${question.rows})` : "–"}</span>
              ${
                question.kind === "estimate"
                  ? `<span>medián odchylky ${number(question.medianDeviation, 2)}</span>`
                  : `<span>obtížnost ${number(question.difficulty)} z 3</span>
                     <span>neví ${question.dontKnow ?? 0}</span>
                     <span>hádalo ${question.guessed} (správně ${question.guessedCorrect})</span>`
              }
              <span>nejasné ${question.unclear}</span>
              <span>vyplněno ${question.answered}/${question.rows}</span>
            </span>
          </summary>
          <div class="q-stat-body">${answerRows(question)}</div>
        </details>`,
        )
        .join("")}`,
    )
    .join("");

  const comments = answers.filter((answer) => answer.comment);
  const commentList = comments.length
    ? `<ul class="comment-list">${comments
        .map(
          (answer) => `
        <li>
          <span class="comment-meta">${labels[answer.no]} · ${nameCell(answer)}</span>
          <span>${e(answer.comment)}</span>
        </li>`,
        )
        .join("")}</ul>`
    : `<p class="muted">Zatím žádné komentáře.</p>`;

  const respondentTable = respondents.length
    ? `
      <div class="table-wrap">
        <table>
          <thead><tr><th>#</th><th>Jméno</th><th>Stav</th><th>Správně</th><th>Vyplněno</th>
            <th>Čas</th><th>Naposledy</th></tr></thead>
          <tbody>
            ${respondents
              .map(
                (respondent, index) => `
              <tr>
                <td class="num">${respondent.submitted ? index + 1 : ""}</td>
                <td>${e(respondent.name)}</td>
                <td>${respondent.submitted ? "odesláno" : `<span class="muted">rozpracované</span>`}</td>
                <td class="num">${respondent.correct}</td>
                <td class="num">${respondent.answered}/${questions.length}</td>
                <td class="num">${respondent.minutes === null ? "–" : `${number(respondent.minutes)} min`}</td>
                <td class="num">${time(respondent.updatedAt)}</td>
              </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>`
    : `<p class="muted">Zatím nikdo nevyplňoval.</p>`;

  return `
    <header class="admin-head">
      <p class="eyebrow">Psyna · pilotáž · admin</p>
      <h1>Statistiky</h1>
      <p class="admin-note">
        Načteno ${time(new Date())}. Statistiky zahrnují i rozpracované vyplnění,
        správnost u otevřených otázek hodnotí automatika podle uznávaných variant.
      </p>
      <div class="admin-actions">
        <button type="button" class="secondary-button" data-action="refresh">Obnovit</button>
        <button type="button" class="secondary-button" data-action="close">Zpět na kvíz</button>
        <button type="button" class="link-button" data-action="logout">Odhlásit</button>
      </div>
    </header>

    <div class="stat-row">
      <div class="stat"><strong>${submitted.length}</strong><span>odesláno</span></div>
      <div class="stat"><strong>${drafts}</strong><span>rozpracováno</span></div>
      <div class="stat"><strong>${averageMinutes === null ? "–" : number(averageMinutes)}</strong><span>min průměrně u odeslaných</span></div>
    </div>

    <section class="round">
      <header class="round-head">
        <h2>Otázky</h2>
        <p class="admin-note">Kliknutím na otázku zobrazíš, co kdo odpověděl.</p>
      </header>
      ${questionList}
    </section>

    <section class="round">
      <header class="round-head"><h2>Komentáře</h2></header>
      ${commentList}
    </section>

    <section class="round">
      <header class="round-head"><h2>Respondenti</h2></header>
      ${respondentTable}
    </section>`;
}
