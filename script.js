// NOVA HOMEPAGE
// Keeps the existing localStorage-based search, notes, activity and quick task features.

function updateClock() {
  const now = new Date();
  const clock = document.getElementById("clock");
  const date = document.getElementById("date");
  if (clock) clock.textContent = now.toLocaleTimeString();
  if (date) date.textContent = now.toDateString();
}
updateClock();
setInterval(updateClock, 1000);

let database;
try {
  database = JSON.parse(localStorage.getItem("novaDatabase")) || {items:{},notes:{},activity:[]};
} catch {
  database = {items:{},notes:{},activity:[]};
}
database.items ||= {};
database.notes ||= {};
database.activity ||= [];

function searchNova() {
  const query = document.getElementById("searchInput").value.trim().toLowerCase();
  const results = document.getElementById("searchResults");
  results.replaceChildren();
  if (!query) { results.textContent = "Type something to search Nova."; return; }
  let found = false;

  function addMatches(collection, icon) {
    Object.keys(collection).forEach(module => {
      (Array.isArray(collection[module]) ? collection[module] : []).forEach(item => {
        if (String(item).toLowerCase().includes(query)) {
          const p = document.createElement("p");
          p.textContent = `${icon} ${module}: ${item}`;
          results.appendChild(p);
          found = true;
        }
      });
    });
  }
  addMatches(database.items, "📦");
  addMatches(database.notes, "📝");
  if (!found) results.textContent = "No results found.";
}

function loadNotes() {
  const list = document.getElementById("recentNotes");
  list.replaceChildren();
  Object.keys(database.notes).forEach(module => {
    (Array.isArray(database.notes[module]) ? database.notes[module] : []).slice(-3).forEach(note => {
      const li = document.createElement("li");
      li.textContent = `☐ ${note}`;
      list.appendChild(li);
    });
  });
}

function loadActivity() {
  const list = document.getElementById("activity");
  list.replaceChildren();
  database.activity.slice(-5).reverse().forEach(item => {
    const li = document.createElement("li");
    li.textContent = `✓ ${item}`;
    list.appendChild(li);
  });
}

function addTask() {
  const task = prompt("New Nova task:");
  if (!task || !task.trim()) return;
  database.activity.push(`Added task: ${task.trim()}`);
  localStorage.setItem("novaDatabase", JSON.stringify(database));
  loadActivity();
}

loadNotes();
loadActivity();
