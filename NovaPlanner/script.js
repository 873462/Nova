/* NOVA PLANNER — foundation build
   Data is stored in this browser's localStorage for now.
   Supabase and AI scheduling will be connected in a later stage. */
(() => {
  "use strict";
  const STORAGE_KEY = "novaPlanner_v1";
  const $ = (id) => document.getElementById(id);
  const today = new Date(); today.setHours(0,0,0,0);
  let state = loadState();
  let currentDate = new Date(today);
  let calendarMode = "month";
  let taskFilter = "all";

  function loadState(){
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return {
        tasks: Array.isArray(saved.tasks) ? saved.tasks : [],
        recurring: Array.isArray(saved.recurring) ? saved.recurring : []
      };
    } catch { return {tasks:[], recurring:[]}; }
  }
  function saveState(){
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch(error){ console.error(error); alert("Nova Planner couldn't save to this browser. Check available storage."); }
  }
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const fmtDate = (date, options={month:"short",day:"numeric"}) => date.toLocaleDateString(undefined, options);
  const parseLocalDate = (value) => { if(!value) return null; const [y,m,d]=value.split("-").map(Number); return new Date(y,m-1,d); };
  const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
  const sameDay = (a,b) => a && b && dateKey(a)===dateKey(b);
  const startOfWeek = (date) => { const d=new Date(date); d.setDate(d.getDate()-d.getDay()); d.setHours(0,0,0,0); return d; };
  const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

  function setView(view){
    document.querySelectorAll(".view-panel").forEach(el=>el.classList.toggle("active",el.id===view+"View"));
    document.querySelectorAll(".nav-link").forEach(el=>el.classList.toggle("active",el.dataset.view===view));
    $("sidebar").classList.remove("open");
    if(view==="calendar") renderCalendar();
    if(view==="tasks") renderTasks();
  }
  document.querySelectorAll(".nav-link").forEach(btn=>btn.addEventListener("click",()=>setView(btn.dataset.view)));
  document.querySelectorAll("[data-go]").forEach(btn=>btn.addEventListener("click",()=>setView(btn.dataset.go)));
  $("mobileMenu").addEventListener("click",()=>$("sidebar").classList.toggle("open"));

  function openTaskDialog(){
    $("taskForm").reset(); $("taskDue").value=""; $("formFeedback").textContent="";
    if(typeof $("taskDialog").showModal==="function") $("taskDialog").showModal();
    else $("taskDialog").setAttribute("open","");
    $("taskTitle").focus();
  }
  function closeTaskDialog(){ if($("taskDialog").open) $("taskDialog").close(); else $("taskDialog").removeAttribute("open"); }
  ["topAddTask","calendarAddTask","tasksAddTask"].forEach(id=>$(id).addEventListener("click",openTaskDialog));
  $("closeDialog").addEventListener("click",closeTaskDialog); $("cancelDialog").addEventListener("click",closeTaskDialog);

  function addTask(data){
    state.tasks.push({id:uid(),title:data.title.trim(),notes:data.notes.trim(),due:data.due||"",hours:data.hours?Number(data.hours):null,priority:data.priority,category:data.category,done:false,createdAt:new Date().toISOString()});
    saveState(); renderAll();
  }
  $("taskForm").addEventListener("submit",e=>{
    e.preventDefault();
    const title=$("taskTitle").value.trim();
    if(!title){$("formFeedback").textContent="Please enter a task name.";return;}
    addTask({title,notes:$("taskNotes").value,due:$("taskDue").value,hours:$("taskHours").value,priority:$("taskPriority").value,category:$("taskCategory").value});
    closeTaskDialog();
  });
  $("quickTaskForm").addEventListener("submit",e=>{
    e.preventDefault(); const raw=$("quickTaskInput").value.trim(); if(!raw)return;
    // This is intentionally a simple capture-only prototype, not AI parsing.
    addTask({title:raw,notes:"Captured from Nova Planner quick entry.",due:"",hours:null,priority:"medium",category:"Other"});
    $("quickTaskInput").value="";
  });

  function toggleTask(id){const task=state.tasks.find(t=>t.id===id);if(task){task.done=!task.done;saveState();renderAll();}}
  function deleteTask(id){state.tasks=state.tasks.filter(t=>t.id!==id);saveState();renderAll();}
  function taskMarkup(task){
    const due=task.due?`Due ${fmtDate(parseLocalDate(task.due),{month:"short",day:"numeric",year:"numeric"})}`:"No deadline";
    return `<article class="task-row ${task.done?"completed":""}">
      <input class="task-check" type="checkbox" aria-label="Mark ${escapeHTML(task.title)} complete" data-toggle="${task.id}" ${task.done?"checked":""}>
      <div class="task-main"><strong>${escapeHTML(task.title)}</strong><small>${escapeHTML(due)}${task.hours?` · ${task.hours}h estimated`:""} · ${escapeHTML(task.category||"Other")}</small></div>
      <div class="task-meta"><span class="priority ${escapeHTML(task.priority)}">${escapeHTML(task.priority)}</span><button class="delete-button" data-delete="${task.id}" aria-label="Delete task">×</button></div>
    </article>`;
  }
  function bindTaskActions(root){
    root.querySelectorAll("[data-toggle]").forEach(el=>el.addEventListener("change",()=>toggleTask(el.dataset.toggle)));
    root.querySelectorAll("[data-delete]").forEach(el=>el.addEventListener("click",()=>deleteTask(el.dataset.delete)));
  }
  function renderTasks(){
    const filtered=state.tasks.filter(t=>taskFilter==="all"||(taskFilter==="open"&&!t.done)||(taskFilter==="done"&&t.done)).sort((a,b)=>(a.due||"9999").localeCompare(b.due||"9999"));
    $("allTasks").innerHTML=filtered.map(taskMarkup).join("");
    $("emptyTasks").classList.toggle("hidden",filtered.length>0);
    bindTaskActions($("allTasks"));
  }
  document.querySelectorAll("[data-filter]").forEach(btn=>btn.addEventListener("click",()=>{taskFilter=btn.dataset.filter;document.querySelectorAll("[data-filter]").forEach(b=>b.classList.toggle("active",b===btn));renderTasks();}));

  function getTaskDateItems(date){
    return state.tasks.filter(t=>t.due&&sameDay(parseLocalDate(t.due),date));
  }
  function renderMiniCalendar(){
    const first=new Date(today.getFullYear(),today.getMonth(),1), start=startOfWeek(first);
    const weekdays=["S","M","T","W","T","F","S"];
    let html=weekdays.map(d=>`<div class="mini-day-name">${d}</div>`).join("");
    for(let i=0;i<42;i++){
      const d=new Date(start);d.setDate(start.getDate()+i);
      const classes=["mini-day",d.getMonth()!==today.getMonth()?"muted":"",sameDay(d,today)?"today":"",getTaskDateItems(d).length?"has-task":""].filter(Boolean).join(" ");
      html+=`<div class="${classes}">${d.getDate()}</div>`;
    }
    $("miniCalendar").innerHTML=html;
    $("overviewMonth").textContent=today.toLocaleDateString(undefined,{month:"long",year:"numeric"});
  }
  function renderCalendar(){
    $("calendarTitle").textContent=currentDate.toLocaleDateString(undefined,{month:"long",year:"numeric"});
    document.querySelectorAll("[data-calendar-view]").forEach(b=>b.classList.toggle("active",b.dataset.calendarView===calendarMode));
    const grid=$("calendarGrid");
    if(calendarMode==="month"){
      grid.className="calendar-grid";
      const first=new Date(currentDate.getFullYear(),currentDate.getMonth(),1), start=startOfWeek(first);
      let html=dayNames.map(d=>`<div class="calendar-weekday">${d.slice(0,3).toUpperCase()}</div>`).join("");
      for(let i=0;i<42;i++){
        const d=new Date(start);d.setDate(start.getDate()+i);
        const classes=["calendar-cell",d.getMonth()!==currentDate.getMonth()?"other-month":"",sameDay(d,today)?"is-today":""].filter(Boolean).join(" ");
        const tasks=getTaskDateItems(d);
        html+=`<div class="${classes}" data-date="${dateKey(d)}"><div class="calendar-date">${d.getDate()}</div>${tasks.slice(0,3).map(t=>`<span class="calendar-item">${escapeHTML(t.title)}</span>`).join("")}${tasks.length>3?`<span class="calendar-item">+${tasks.length-3} more</span>`:""}</div>`;
      }
      grid.innerHTML=html;
      grid.querySelectorAll("[data-date]").forEach(cell=>cell.addEventListener("click",()=>{currentDate=parseLocalDate(cell.dataset.date);calendarMode="day";renderCalendar();}));
    } else if(calendarMode==="week"){
      grid.className="calendar-grid";const start=startOfWeek(currentDate);let html='<div class="week-view">';
      for(let i=0;i<7;i++){const d=new Date(start);d.setDate(start.getDate()+i);const items=getTaskDateItems(d);html+=`<div class="week-row"><strong>${dayNames[i]}<br><small>${fmtDate(d)}</small></strong><div class="week-events">${items.length?items.map(t=>`<span class="week-chip">${escapeHTML(t.title)}${t.hours?` · ${t.hours}h`:""}</span>`).join(""):'<span class="muted">No deadlines</span>'}</div></div>`;}
      grid.innerHTML=html+"</div>";
      $("calendarTitle").textContent=`Week of ${fmtDate(start,{month:"short",day:"numeric"})}`;
    } else {
      grid.className="calendar-grid";const items=getTaskDateItems(currentDate);
      grid.innerHTML=`<div class="day-view"><div class="day-row"><strong>${currentDate.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"})}</strong><div class="week-events">${items.length?items.map(t=>`<span class="week-chip">${escapeHTML(t.title)}${t.hours?` · ${t.hours}h estimated`:""}</span>`).join(""):'<span class="muted">No deadlines or scheduled sessions on this date.</span>'}</div></div></div>`;
      $("calendarTitle").textContent=currentDate.toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric"});
    }
  }
  document.querySelectorAll("[data-calendar-view]").forEach(b=>b.addEventListener("click",()=>{calendarMode=b.dataset.calendarView;renderCalendar();}));
  $("prevMonth").addEventListener("click",()=>{currentDate.setMonth(currentDate.getMonth()-(calendarMode==="day"?0:calendarMode==="week"?0:1));if(calendarMode==="week")currentDate.setDate(currentDate.getDate()-7);if(calendarMode==="day")currentDate.setDate(currentDate.getDate()-1);renderCalendar();});
  $("nextMonth").addEventListener("click",()=>{if(calendarMode==="month")currentDate.setMonth(currentDate.getMonth()+1);else currentDate.setDate(currentDate.getDate()+(calendarMode==="week"?7:1));renderCalendar();});
  $("goToday").addEventListener("click",()=>{currentDate=new Date(today);renderCalendar();});

  function renderRecurring(){
    const list=$("recurringList");
    const sorted=[...state.recurring].sort((a,b)=>Number(a.day)-Number(b.day)||a.start.localeCompare(b.start));
    list.innerHTML=sorted.length?sorted.map(item=>`<div class="recurring-item"><div><strong>${escapeHTML(item.name)}</strong><small>${dayNames[Number(item.day)]} · ${escapeHTML(item.start)}–${escapeHTML(item.end)}</small></div><button class="delete-button" data-remove-recurring="${item.id}" aria-label="Remove commitment">×</button></div>`).join(""):'<p class="subheading">No recurring commitments added yet.</p>';
    list.querySelectorAll("[data-remove-recurring]").forEach(btn=>btn.addEventListener("click",()=>{state.recurring=state.recurring.filter(x=>x.id!==btn.dataset.removeRecurring);saveState();renderRecurring();}));
  }
  $("recurringForm").addEventListener("submit",e=>{
    e.preventDefault();const name=$("recurringName").value.trim(),start=$("recurringStart").value,end=$("recurringEnd").value;
    if(!name||!start||!end||end<=start){alert("Please enter a valid activity and an end time later than the start time.");return;}
    state.recurring.push({id:uid(),name,day:$("recurringDay").value,start,end});saveState();$("recurringForm").reset();$("recurringStart").value="09:00";$("recurringEnd").value="10:00";renderRecurring();
  });

  function renderOverview(){
    const open=state.tasks.filter(t=>!t.done);
    const soon=open.filter(t=>t.due&&parseLocalDate(t.due)>=today&&parseLocalDate(t.due)<=new Date(today.getFullYear(),today.getMonth(),today.getDate()+7));
    const hours=state.tasks.reduce((sum,t)=>sum+(Number(t.hours)||0),0);
    $("openTaskStat").textContent=open.length;$("deadlineStat").textContent=soon.length;$("plannedHoursStat").textContent=hours.toFixed(hours%1?1:0)+"h";
    $("navTaskCount").textContent=open.length;
    const upcoming=[...open].sort((a,b)=>(a.due||"9999").localeCompare(b.due||"9999")).slice(0,5);
    $("upcomingTasks").innerHTML=upcoming.length?upcoming.map(taskMarkup).join(""):'<div class="empty-state"><p>No upcoming tasks yet. Add one to get started.</p></div>';
    bindTaskActions($("upcomingTasks"));
  }
  function renderAll(){renderOverview();renderMiniCalendar();renderTasks();renderRecurring();renderCalendar();}
  $("todayLabel").textContent=today.toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"});
  renderAll();
})();