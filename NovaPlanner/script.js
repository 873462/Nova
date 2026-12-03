/* NOVA PLANNER — Supabase sync + built-in, no-API scheduling assistant.
   The assistant runs in this browser and does not call a paid AI service. */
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
        recurring: Array.isArray(saved.recurring) ? saved.recurring : [],
        events: Array.isArray(saved.events) ? saved.events : [],
        proposals: Array.isArray(saved.proposals) ? saved.proposals : []
      };
    } catch { return {tasks:[], recurring:[], events:[], proposals:[]}; }
  }
  let cloudClient = null;
  let currentUser = null;
  let cloudReady = false;
  let cloudWriteQueue = Promise.resolve();
  let realtimeChannel = null;
  let realtimeRefreshTimer = null;
  function saveState(){
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch(error){ console.error(error); alert("Nova Planner couldn't save to this browser. Check available storage."); }
    if (cloudReady && currentUser) {
      cloudWriteQueue = cloudWriteQueue.then(() => syncStateToCloud()).catch(err => {
        console.error("Cloud sync failed", err);
        setCloudStatus("Sync error", "error");
      });
    }
  }
  function setCloudStatus(label, kind=""){
    const el=$("cloudStatus");
    if(el){el.textContent=label;el.className="cloud-status "+kind;}
    const dot=document.querySelector(".status-dot");
    if(dot) dot.style.background=kind==="connected"?"#53d6a0":kind==="error"?"#ff7888":"#f4bd62";
    const side=document.querySelector(".sidebar-bottom p");
    if(side) side.textContent=kind==="connected"?"Your planner is synced to your Nova account.":"Sign in to sync your planner across devices.";
  }
  function dbTask(t){return {id:t.id,user_id:currentUser.id,title:t.title,notes:t.notes||"",due_date:t.due||null,estimated_hours:t.hours||null,priority:t.priority||"medium",category:t.category||"Other",is_done:!!t.done};}
  function dbRecurring(r){return {id:r.id,user_id:currentUser.id,name:r.name,day_of_week:Number(r.day),start_time:r.start,end_time:r.end,notes:r.notes||""};}
  async function syncStateToCloud(){
    if(!cloudClient||!currentUser||!cloudReady)return;
    const taskRows=state.tasks.map(dbTask), recurringRows=state.recurring.map(dbRecurring);
    if(taskRows.length){
      const r=await cloudClient.from("planner_tasks").upsert(taskRows,{onConflict:"id"});
      if(r.error)throw r.error;
    }
    if(recurringRows.length){
      const r=await cloudClient.from("planner_recurring").upsert(recurringRows,{onConflict:"id"});
      if(r.error)throw r.error;
    }
    setCloudStatus("Synced","connected");
  }
  function queueCloudDelete(table,id){
    if(!cloudClient||!currentUser||!cloudReady)return;
    cloudWriteQueue=cloudWriteQueue.then(async()=>{
      const {error}=await cloudClient.from(table).delete().eq("id",id).eq("user_id",currentUser.id);
      if(error)throw error;
      setCloudStatus("Synced","connected");
    }).catch(err=>{
      console.error("Cloud delete failed",err);
      setCloudStatus("Sync error","error");
    });
  }
  async function removeOrphanedPlannedSessions(tasks, events){
    if(!cloudClient||!currentUser)return events||[];
    const activeIds=new Set((tasks||[]).map(t=>t.id));
    const activeTitles=new Set((tasks||[]).map(t=>String(t.title||"").trim().toLowerCase()));
    const stale=(events||[]).filter(e=>{
      if(e.event_type!=="planned_session")return false;
      if(e.task_id)return !activeIds.has(e.task_id);
      const title=String(e.title||"").trim().toLowerCase();
      return /english/.test(title)&&/assignment/.test(title)&&!activeTitles.has(title);
    });
    if(stale.length){
      const ids=stale.map(e=>e.id).filter(Boolean);
      if(ids.length){
        const {error}=await cloudClient.from("planner_events").delete().in("id",ids).eq("user_id",currentUser.id);
        if(error)throw error;
      }
    }
    const staleIds=new Set(stale.map(e=>e.id));
    return (events||[]).filter(e=>!staleIds.has(e.id));
  }
  async function refreshCloudState(){
    if(!cloudClient||!currentUser||!cloudReady)return;
    const [tasksRes,recurringRes,eventsRes,proposalsRes]=await Promise.all([
      cloudClient.from("planner_tasks").select("*").eq("user_id",currentUser.id).order("due_date",{ascending:true}),
      cloudClient.from("planner_recurring").select("*").eq("user_id",currentUser.id).order("day_of_week"),
      cloudClient.from("planner_events").select("*").eq("user_id",currentUser.id).order("starts_at"),
      cloudClient.from("planner_proposals").select("*").eq("user_id",currentUser.id).eq("status","pending")
    ]);
    for(const r of [tasksRes,recurringRes,eventsRes,proposalsRes])if(r.error)throw r.error;
    eventsRes.data=await removeOrphanedPlannedSessions(tasksRes.data||[],eventsRes.data||[]);
    state.tasks=(tasksRes.data||[]).map(t=>({id:t.id,title:t.title,notes:t.notes||"",due:t.due_date||"",hours:t.estimated_hours,priority:t.priority,category:t.category,done:t.is_done,createdAt:t.created_at}));
    state.recurring=(recurringRes.data||[]).map(r=>({id:r.id,name:r.name,day:String(r.day_of_week),start:String(r.start_time).slice(0,5),end:String(r.end_time).slice(0,5),notes:r.notes||""}));
    state.events=eventsRes.data||[];
    state.proposals=proposalsRes.data||[];
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    renderAll();
    renderProposalCards();
    setCloudStatus("Live sync","connected");
  }
  function stopRealtimeSync(){
    if(realtimeRefreshTimer){clearTimeout(realtimeRefreshTimer);realtimeRefreshTimer=null;}
    if(realtimeChannel&&cloudClient){cloudClient.removeChannel(realtimeChannel).catch(()=>{});}
    realtimeChannel=null;
  }
  function startRealtimeSync(){
    stopRealtimeSync();
    if(!cloudClient||!currentUser)return;
    const userId=currentUser.id;
    const refreshSoon=()=>{
      if(realtimeRefreshTimer)clearTimeout(realtimeRefreshTimer);
      realtimeRefreshTimer=setTimeout(()=>{
        realtimeRefreshTimer=null;
        if(currentUser?.id!==userId||!cloudReady)return;
        refreshCloudState().catch(error=>{console.error("Realtime refresh failed",error);setCloudStatus("Sync error","error");});
      },250);
    };
    realtimeChannel=cloudClient.channel("nova-planner-"+userId)
      .on("postgres_changes",{event:"*",schema:"public",table:"planner_tasks",filter:"user_id=eq."+userId},refreshSoon)
      .on("postgres_changes",{event:"*",schema:"public",table:"planner_recurring",filter:"user_id=eq."+userId},refreshSoon)
      .on("postgres_changes",{event:"*",schema:"public",table:"planner_events",filter:"user_id=eq."+userId},refreshSoon)
      .on("postgres_changes",{event:"*",schema:"public",table:"planner_proposals",filter:"user_id=eq."+userId},refreshSoon)
      .subscribe(status=>{
        if(status==="SUBSCRIBED")setCloudStatus("Live sync","connected");
        else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT")setCloudStatus("Sync reconnecting","error");
      });
  }
  async function loadCloudState(){
    if(!cloudClient||!currentUser)return;
    setCloudStatus("Syncing…");
    const localSnapshot=loadState();
    const migrationKey="novaPlanner_cloud_migrated_"+currentUser.id;
    const [tasksRes,recurringRes,eventsRes,proposalsRes]=await Promise.all([
      cloudClient.from("planner_tasks").select("*").eq("user_id",currentUser.id).order("due_date",{ascending:true}),
      cloudClient.from("planner_recurring").select("*").eq("user_id",currentUser.id).order("day_of_week"),
      cloudClient.from("planner_events").select("*").eq("user_id",currentUser.id).order("starts_at"),
      cloudClient.from("planner_proposals").select("*").eq("user_id",currentUser.id).eq("status","pending")
    ]);
    for(const r of [tasksRes,recurringRes,eventsRes,proposalsRes])if(r.error)throw r.error;

    let cloudTasks=tasksRes.data||[];
    let cloudRecurring=recurringRes.data||[];
    const migrationAlreadyDone=localStorage.getItem(migrationKey)==="1";

    // Import browser-local data once, but only when every cloud collection is empty.
    // Existing cloud data wins so another device's data is never overwritten.
    const cloudIsEmpty=cloudTasks.length===0&&cloudRecurring.length===0&&
      (eventsRes.data||[]).length===0&&(proposalsRes.data||[]).length===0;
    if(!migrationAlreadyDone && cloudIsEmpty){
      const taskRows=localSnapshot.tasks.map(dbTask);
      const recurringRows=localSnapshot.recurring.map(dbRecurring);
      const validTaskIds=new Set(taskRows.map(t=>t.id));
      const eventRows=(localSnapshot.events||[]).filter(e=>e.title&&e.starts_at&&e.ends_at).map(e=>({
        user_id:currentUser.id,title:e.title,event_type:e.event_type==="fixed_event"?"fixed_event":"planned_session",
        starts_at:e.starts_at,ends_at:e.ends_at,task_id:validTaskIds.has(e.task_id)?e.task_id:null,notes:e.notes||""
      }));
      const proposalRows=(localSnapshot.proposals||[]).filter(p=>p.proposal).map(p=>({
        user_id:currentUser.id,title:p.title||"Suggested schedule",proposal:p.proposal,status:"pending"
      }));
      if(taskRows.length){const {error}=await cloudClient.from("planner_tasks").upsert(taskRows,{onConflict:"id"});if(error)throw error;}
      if(recurringRows.length){const {error}=await cloudClient.from("planner_recurring").upsert(recurringRows,{onConflict:"id"});if(error)throw error;}
      if(eventRows.length){const {error}=await cloudClient.from("planner_events").insert(eventRows);if(error)throw error;}
      if(proposalRows.length){const {error}=await cloudClient.from("planner_proposals").insert(proposalRows);if(error)throw error;}
      localStorage.setItem(migrationKey,"1");
      const [t2,r2,e2,p2]=await Promise.all([
        cloudClient.from("planner_tasks").select("*").eq("user_id",currentUser.id).order("due_date",{ascending:true}),
        cloudClient.from("planner_recurring").select("*").eq("user_id",currentUser.id).order("day_of_week"),
        cloudClient.from("planner_events").select("*").eq("user_id",currentUser.id).order("starts_at"),
        cloudClient.from("planner_proposals").select("*").eq("user_id",currentUser.id).eq("status","pending")
      ]);
      for(const r of [t2,r2,e2,p2])if(r.error)throw r.error;
      cloudTasks=t2.data||[];cloudRecurring=r2.data||[];
      eventsRes.data=e2.data||[];proposalsRes.data=p2.data||[];
    } else if(!migrationAlreadyDone){
      // Existing cloud data wins; don't merge stale browser data into it.
      localStorage.setItem(migrationKey,"1");
    }

    eventsRes.data=await removeOrphanedPlannedSessions(cloudTasks,eventsRes.data||[]);
    state.tasks=cloudTasks.map(t=>({id:t.id,title:t.title,notes:t.notes||"",due:t.due_date||"",hours:t.estimated_hours,priority:t.priority,category:t.category,done:t.is_done,createdAt:t.created_at}));
    state.recurring=cloudRecurring.map(r=>({id:r.id,name:r.name,day:String(r.day_of_week),start:String(r.start_time).slice(0,5),end:String(r.end_time).slice(0,5),notes:r.notes||""}));
    state.events=eventsRes.data||[];
    state.proposals=proposalsRes.data||[];
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    cloudReady=true;setCloudStatus("Synced","connected");renderAll();renderProposalCards();startRealtimeSync();
  }
  async function initializeCloud(){
    const cfg=window.NOVA_SUPABASE_CONFIG;
    if(!window.supabase||!cfg||!cfg.url||cfg.url.includes("YOUR_")||!cfg.anonKey||cfg.anonKey.includes("YOUR_")){
      setCloudStatus("Local only");return;
    }
    cloudClient=window.supabase.createClient(cfg.url,cfg.anonKey);
    const {data:{session}}=await cloudClient.auth.getSession();
    if(session){currentUser=session.user;await loadCloudState();updateAuthButton();}
    else{setCloudStatus("Not signed in");updateAuthButton();}
    cloudClient.auth.onAuthStateChange(async(_event,session)=>{
      const nextUser=session?.user||null;
      if(nextUser?.id && nextUser.id===currentUser?.id && cloudReady){updateAuthButton();return;}
      stopRealtimeSync();currentUser=nextUser;cloudReady=false;updateAuthButton();
      if(currentUser){try{await loadCloudState();}catch(e){console.error(e);setCloudStatus("Database error","error");}}
      else{setCloudStatus("Not signed in");}
    });
  }
  function updateAuthButton(){
    const b=$("authButton");if(!b)return;
    b.textContent=currentUser?"Sign out":"Sign in to sync";
    b.title=currentUser?`Signed in as ${currentUser.email||"Nova user"}`:"Sign in with your email to sync across devices";
  }
  async function handleAuth(){
    if(!cloudClient){alert("Add your Supabase URL and anon key to planner/config.js first.");return;}
    if(currentUser){stopRealtimeSync();await cloudClient.auth.signOut();currentUser=null;cloudReady=false;setCloudStatus("Not signed in");updateAuthButton();return;}
    const email=prompt("Enter your email address. Nova will send you a secure sign-in link:");
    if(!email||!email.includes("@"))return;
    const {error}=await cloudClient.auth.signInWithOtp({email,options:{emailRedirectTo:window.location.href.split("#")[0]}});
    if(error){alert("Sign-in email could not be sent: "+error.message);return;}
    alert("Check your email and open the Nova sign-in link on this device.");
  }
  $("authButton").addEventListener("click",handleAuth);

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
  function addChatBubble(text,who="assistant",isError=false){
    const box=$("chatMessages");const node=document.createElement("div");
    node.className="chat-bubble "+who+(isError?" error":"");node.textContent=text;
    box.appendChild(node);box.scrollTop=box.scrollHeight;
  }
  function parseDueDate(message){
    const text=message.toLowerCase();
    const now=new Date();now.setHours(0,0,0,0);
    if(/\btoday\b/.test(text))return dateKey(now);
    if(/\btomorrow\b/.test(text)){const d=new Date(now);d.setDate(d.getDate()+1);return dateKey(d);}
    const iso=text.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
    if(iso){const d=new Date(Number(iso[1]),Number(iso[2])-1,Number(iso[3]));if(!isNaN(d))return dateKey(d);}
    const months={jan:0,january:0,feb:1,february:1,mar:2,march:2,apr:3,april:3,may:4,jun:5,june:5,jul:6,july:6,aug:7,august:7,sep:8,sept:8,september:8,oct:9,october:9,nov:10,november:10,dec:11,december:11};
    const named=text.match(/\b(january|february|march|april|may|june|july|august|september|sept|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/);
    if(named){let year=named[3]?Number(named[3]):now.getFullYear();let d=new Date(year,months[named[1]],Number(named[2]));if(!named[3]&&d<now)d.setFullYear(year+1);if(!isNaN(d))return dateKey(d);}
    const weekdays={sunday:0,monday:1,tuesday:2,wednesday:3,thursday:4,friday:5,saturday:6};
    const wd=text.match(/\b(?:next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
    if(wd){const d=new Date(now);let diff=(weekdays[wd[1]]-d.getDay()+7)%7;if(diff===0||/\bnext\b/.test(wd[0]))diff+=7;d.setDate(d.getDate()+diff);return dateKey(d);}
    return "";
  }
  function extractTask(message){
    const text=message.trim();
    const intent=/\b(assignment|homework|essay|project|test|exam|quiz|lab|report|presentation|worksheet|task|deadline|study for|finish|complete|work on)\b/i.test(text);
    if(!intent)return null;
    const hoursMatch=text.match(/\b(?:about|around|approximately|approx\.?|estimated?\s*)?([0-9]+(?:\.[0-9]+)?)\s*(?:hours?|hrs?|h)\b/i);
    const hours=hoursMatch?Math.max(0.25,Math.min(100,Number(hoursMatch[1]))):null;
    const priority=/\b(high|urgent|important)\s*(?:priority)?\b/i.test(text)?"high":/\b(low)\s*priority\b/i.test(text)?"low":"medium";
    let title=text
      .replace(/\b(i have|i've got|i need to|i need|please add|add|create|remind me about|remind me to|can you add)\b/ig,"")
      .replace(/\b(?:due|by)\s+(?:today|tomorrow|next\s+\w+|\w+\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+20\d{2})?|20\d{2}-\d{1,2}-\d{1,2}).*$/i,"")
      .replace(/\b(?:high|medium|low|urgent|important)\s*(?:priority)?\b/ig,"")
      .replace(/\b(?:about|around|approximately|approx\.?|estimated?)?\s*[0-9]+(?:\.[0-9]+)?\s*(?:hours?|hrs?|h)\b/ig,"")
      .replace(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:hours?|hrs?|h)\s*(?:(?:on|for|and)\s*)?(?:the\s*)?(?:\d{1,2}(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty[- ]first|twenty[- ]second|twenty[- ]third|twenty[- ]fourth|twenty[- ]fifth|twenty[- ]sixth|twenty[- ]seventh|twenty[- ]eighth|twenty[- ]ninth|thirtieth|thirty[- ]first)\b/ig,"")
      .replace(/\bsplit\s+(?:it\s+)?into\s+two\s+(?:sections|sessions|blocks)\b/ig,"")
      .replace(/\b(help me plan it|help me plan|plan it|schedule it|please|to finish it)\b/ig,"")
      .replace(/[,.!?;:]+/g," ").replace(/\s+/g," ").trim();
    title=title.replace(/^(a|an|the|my)\s+/i,"").replace(/^(for|to)\s+/i,"").trim();
    if(!title)title="New assignment";
    if(title.length>100)title=title.slice(0,100).trim();
    const category=/\b(essay|assignment|homework|test|exam|quiz|lab|worksheet|report|presentation)\b/i.test(title)?"School":/\b(project|build|robot|website|code|program)\b/i.test(title)?"Project":"Other";
    return {title,notes:text,due:parseDueDate(text),hours,priority,category};
  }
  function overlaps(aStart,aEnd,bStart,bEnd){return aStart<bEnd&&aEnd>bStart;}
  const numberWords = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12};
  const ordinalDays = {first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8,ninth:9,tenth:10,eleventh:11,twelfth:12,thirteenth:13,fourteenth:14,fifteenth:15,sixteenth:16,seventeenth:17,eighteenth:18,nineteenth:19,twentieth:20,twentyfirst:21,twentysecond:22,twentythird:23,twentyfourth:24,twentyfifth:25,twentysixth:26,twentyseventh:27,twentyeighth:28,twentyninth:29,thirtieth:30,thirtyfirst:31};
  function dayNumber(value){
    const clean=String(value).toLowerCase().replace(/[-\s]/g,"");
    if(ordinalDays[clean])return ordinalDays[clean];
    const n=Number(clean.replace(/(st|nd|rd|th)$/,""));
    return Number.isInteger(n)&&n>=1&&n<=31?n:null;
  }
  function parseRequestedSchedule(message, dueValue){
    const due=dueValue?parseLocalDate(dueValue):parseLocalDate(parseDueDate(message));
    if(!due)return null;
    const durationWords=Object.keys(numberWords).join("|");
    const dayWords=Object.keys(ordinalDays).join("|");
    const dayToken=`(?:\\d{1,2}(?:st|nd|rd|th)?|${dayWords})`;
    const re=new RegExp(`\\b(${durationWords}|\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?|h)\\s*(?:(?:on|for|and)\\s*)?(?:the\\s*)?(${dayToken})\\b`,"gi");
    const matches=[...message.matchAll(re)];
    if(matches.length<2)return null;
    const entries=[];
    for(let i=0;i<matches.length;i++){
      const m=matches[i], raw=String(m[1]).toLowerCase();
      const hours=numberWords[raw]||Number(raw);
      const day=dayNumber(m[2]);
      if(!hours||!day)continue;
      const nextIndex=i+1<matches.length?matches[i+1].index:message.length;
      const tail=message.slice(m.index,nextIndex);
      entries.push({day,hours,split:/split\s+(?:it\s+)?into\s+two|two\s+(?:sections|sessions|blocks)/i.test(tail)});
    }
    if(entries.length<2)return null;
    const unique=new Set(entries.map(e=>e.day));
    if(unique.size!==entries.length)return null;
    const total=entries.reduce((sum,e)=>sum+e.hours,0);
    return {year:due.getFullYear(),month:due.getMonth(),entries,total};
  }
  function toClock(minutes){
    return `${String(Math.floor(minutes/60)).padStart(2,"0")}:${String(minutes%60).padStart(2,"0")}`;
  }
  function buildExplicitProposal(task, requested){
    const sessions=[];
    for(const entry of requested.entries){
      const date=new Date(requested.year,requested.month,entry.day);
      if(date.getMonth()!==requested.month||date.getDate()!==entry.day||date<today)return null;
      const key=dateKey(date), weekend=date.getDay()===0||date.getDay()===6;
      const dayStart=weekend?9*60:16*60, dayEnd=weekend?18*60:21*60;
      const blocks=[
        ...state.recurring.filter(r=>Number(r.day)===date.getDay()).map(r=>({start:r.start,end:r.end})),
        ...state.events.filter(e=>e.starts_at&&sameDay(new Date(e.starts_at),date)).map(e=>({start:new Date(e.starts_at).toTimeString().slice(0,5),end:new Date(e.ends_at).toTimeString().slice(0,5)}))
      ];
      const parts=entry.split&&entry.hours>1?[entry.hours/2,entry.hours/2]:[entry.hours];
      const preferred=weekend&&parts.length===2?[9*60,13*60]:[dayStart];
      for(let partIndex=0;partIndex<parts.length;partIndex++){
        const duration=Math.round(parts[partIndex]*60);
        let found=null;
        const starts=[preferred[partIndex]??dayStart];
        // If the preferred start conflicts, look for the next available half-hour slot.
        for(let m=starts[0];m+duration<=dayEnd&&!found;m+=30){
          const blocked=blocks.some(b=>{
            const bs=Number(b.start.slice(0,2))*60+Number(b.start.slice(3,5));
            const be=Number(b.end.slice(0,2))*60+Number(b.end.slice(3,5));
            return overlaps(m,m+duration,bs,be);
          });
          const proposed=sessions.some(s=>s.date===key&&overlaps(m,m+duration,
            Number(s.start_time.slice(0,2))*60+Number(s.start_time.slice(3,5)),
            Number(s.end_time.slice(0,2))*60+Number(s.end_time.slice(3,5))));
          if(!blocked&&!proposed)found=m;
        }
        if(found===null)return null;
        sessions.push({date:key,start_time:toClock(found),end_time:toClock(found+duration),task_title:task.title,task_id:task.id,reason:"Scheduled on the date and for the duration you requested"});
      }
    }
    return {id:uid(),title:"Your requested study schedule",status:"pending",proposal:{summary:`I used your exact daily allocation of ${requested.total} hours. ${sessions.length} sessions are ready for your review; nothing has been added to the calendar yet.`,sessions}};
  }
  function buildLocalProposal(){
    const open=state.tasks.filter(t=>!t.done);
    if(!open.length)return null;
    const now=new Date();const todayStart=new Date(now);todayStart.setHours(0,0,0,0);
    const tasks=[...open].sort((a,b)=>{
      const dueA=a.due||"9999-12-31",dueB=b.due||"9999-12-31";
      if(dueA!==dueB)return dueA.localeCompare(dueB);
      const rank={high:0,medium:1,low:2};return (rank[a.priority]??1)-(rank[b.priority]??1);
    });
    const sessions=[];const dailyLoad={};
    const recurringBlocks=(date)=>state.recurring.filter(r=>Number(r.day)===date.getDay()).map(r=>({start:r.start,end:r.end}));
    const eventBlocks=(date)=>state.events.filter(e=>e.starts_at&&sameDay(new Date(e.starts_at),date)).map(e=>({start:new Date(e.starts_at).toTimeString().slice(0,5),end:new Date(e.ends_at).toTimeString().slice(0,5)}));
    for(const task of tasks){
      let remaining=Number(task.hours)||1;
      const due=task.due?parseLocalDate(task.due):new Date(todayStart.getTime()+7*86400000);
      if(!due||due<todayStart)continue;
      for(let offset=0;offset<21&&remaining>0.01;offset++){
        const day=new Date(todayStart);day.setDate(day.getDate()+offset);
        if(day>due)break;
        const key=dateKey(day);if((dailyLoad[key]||0)>=3)continue;
        const weekend=day.getDay()===0||day.getDay()===6;
        const startHour=weekend?9:16,endHour=weekend?18:21;
        const blocks=[...recurringBlocks(day),...eventBlocks(day)];
        for(let minute=startHour*60;minute<endHour*60&&remaining>0.01;minute+=30){
          const actualNow=offset===0?now.getHours()*60+now.getMinutes():0;
          if(offset===0&&minute<actualNow+15)continue;
          const load=dailyLoad[key]||0;if(load>=3)break;
          const chunk=Math.min(remaining,load===0?1.5:1.0,3-load);
          const duration=Math.max(30,Math.ceil(chunk*60/30)*30);
          if(minute+duration>endHour*60)continue;
          const toTime=m=>`${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;
          const start=toTime(minute),end=toTime(minute+duration);
          if(blocks.some(b=>overlaps(minute,minute+duration,Number(b.start.slice(0,2))*60+Number(b.start.slice(3,5)),Number(b.end.slice(0,2))*60+Number(b.end.slice(3,5)))))continue;
          if(sessions.some(s=>s.date===key&&overlaps(minute,minute+duration,Number(s.start_time.slice(0,2))*60+Number(s.start_time.slice(3,5)),Number(s.end_time.slice(0,2))*60+Number(s.end_time.slice(3,5)))))continue;
          sessions.push({date:key,start_time:start,end_time:end,task_title:task.title,task_id:task.id,reason:`Suggested ${Math.round(duration/60*10)/10} hour work block before the deadline`});
          const used=duration/60;remaining=Math.max(0,remaining-used);dailyLoad[key]=(dailyLoad[key]||0)+used;minute+=duration-30;
        }
      }
    }
    if(!sessions.length)return null;
    return {id:uid(),title:"Suggested study schedule",status:"pending",proposal:{summary:`I arranged ${sessions.length} work session${sessions.length===1?"":"s"} around your recurring commitments and existing calendar events. Review the dates and times before approving.`,sessions}};
  }
  async function saveProposal(proposal){
    if(cloudClient&&currentUser){
      const row={user_id:currentUser.id,title:proposal.title,proposal:proposal.proposal,status:"pending"};
      const {data,error}=await cloudClient.from("planner_proposals").insert(row).select("*").single();
      if(error)throw error;
      state.proposals.unshift(data);
    }else state.proposals.unshift(proposal);
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));renderProposalCards();
  }
  async function askNova(message){
    const send=$("sendAiMessage");send.disabled=true;send.textContent="Working…";
    const thinking=document.createElement("div");thinking.className="ai-thinking";thinking.textContent="Nova is organizing your tasks and checking your available time…";$("chatMessages").appendChild(thinking);
    try{
      const parsedTask=extractTask(message);
      const existingMatch=parsedTask?state.tasks.find(t=>t.title.trim().toLowerCase()===parsedTask.title.trim().toLowerCase()&&!t.done):null;
      const existingMention=state.tasks.find(t=>!t.done&&message.toLowerCase().includes(t.title.toLowerCase()));
      const targetDue=parsedTask?.due||(existingMatch||existingMention)?.due||"";
      const requested=parseRequestedSchedule(message,targetDue);
      let task=existingMatch||existingMention||null;
      if(parsedTask){
        if(task){
          task.due=parsedTask.due||task.due;
          if(/\b(high|medium|low|urgent|important)\s*(?:priority)?\b/i.test(message))task.priority=parsedTask.priority;
          task.category=parsedTask.category||task.category;
          if(parsedTask.notes)task.notes=parsedTask.notes;
          if(parsedTask.hours)task.hours=parsedTask.hours;
          if(requested)task.hours=requested.total;
          saveState();renderAll();
          addChatBubble(`Updated “${task.title}”${task.due?` with a deadline of ${task.due}`:""}${task.hours?` and an estimate of ${task.hours} hours`:""}.`);
        }else{
          if(requested)parsedTask.hours=requested.total;
          task={id:uid(),title:parsedTask.title.trim(),notes:parsedTask.notes.trim(),due:parsedTask.due||"",hours:parsedTask.hours?Number(parsedTask.hours):null,priority:parsedTask.priority,category:parsedTask.category,done:false,createdAt:new Date().toISOString()};
          state.tasks.push(task);saveState();renderAll();
          addChatBubble(`Added “${task.title}”${task.due?` with a deadline of ${task.due}`:""}${task.hours?` and an estimate of ${task.hours} hours`:""}.`);
        }
      }else if(requested&&task){
        task.hours=requested.total;saveState();renderAll();
        addChatBubble(`Updated “${task.title}” to ${requested.total} estimated hours.`);
      }
      const wantsPlan=/\b(plan|schedule|organize|make time|when should|help me manage|my week|this week|split into two)\b/i.test(message)||!!(task&&task.due&&task.hours)||!!requested;
      if(!parsedTask&&!task&&!wantsPlan){
        addChatBubble("I can organize assignments and suggest study sessions. Include the assignment name, deadline, total hours, and any exact daily allocations you want.");
        return;
      }
      if(wantsPlan){
        let proposal=null;
        if(requested&&task){
          proposal=buildExplicitProposal(task,requested);
          if(!proposal){
            addChatBubble("I understood your requested daily hours, but couldn't fit every session around your recurring commitments and existing events. No calendar changes were made. Please adjust a date or time and try again.");
            return;
          }
        }else{
          proposal=buildLocalProposal();
        }
        if(proposal){await saveProposal(proposal);addChatBubble(proposal.proposal.summary+" Your calendar will not change unless you approve the proposal.");}
        else addChatBubble("I couldn't find suitable sessions. Check that the task has a future deadline and an estimated number of hours, and that your recurring commitments are entered.");
      }else if(task){addChatBubble("Your task is saved. Add a deadline and estimated hours if you'd like Nova to suggest a schedule.");}
    }catch(error){console.error(error);addChatBubble("Nova couldn't save that proposal: "+(error.message||"Please try again."),"assistant",true);}
    finally{thinking.remove();send.disabled=false;send.textContent="Send ↗";}
  }
  $("quickTaskForm").addEventListener("submit",e=>{
    e.preventDefault();const raw=$("quickTaskInput").value.trim();if(!raw)return;
    addChatBubble(raw,"user");$("quickTaskInput").value="";askNova(raw);
  });
  async function approveProposal(id){
    const proposal=state.proposals.find(p=>p.id===id);if(!proposal)return;
    const sessions=proposal.proposal?.sessions||[];if(!sessions.length)return;
    const rows=sessions.map(s=>{
      const start=new Date(`${s.date}T${s.start_time}:00`),end=new Date(`${s.date}T${s.end_time}:00`);
      return {user_id:currentUser?.id||null,title:s.task_title||proposal.title,event_type:"planned_session",starts_at:start.toISOString(),ends_at:end.toISOString(),task_id:s.task_id||null,notes:s.reason||""};
    });
    if(cloudClient&&currentUser){
      const {error:insertError}=await cloudClient.from("planner_events").insert(rows);
      if(insertError){alert("Could not approve this plan: "+insertError.message);return;}
      const {error:updateError}=await cloudClient.from("planner_proposals").update({status:"approved"}).eq("id",id).eq("user_id",currentUser.id);
      if(updateError){alert("Sessions were saved, but proposal status could not be updated. Please refresh.");return;}
      const {data}=await cloudClient.from("planner_events").select("*").eq("user_id",currentUser.id).order("starts_at");state.events=data||[];
    }else{
      state.events.push(...rows.map((r,i)=>({...r,id:uid()})));
    }
    state.proposals=state.proposals.filter(p=>p.id!==id);localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    renderProposalCards();renderCalendar();renderMiniCalendar();addChatBubble("Plan approved! The proposed sessions are now on your calendar.");
  }
  async function rejectProposal(id){
    if(cloudClient&&currentUser){
      const {error}=await cloudClient.from("planner_proposals").update({status:"rejected"}).eq("id",id).eq("user_id",currentUser.id);
      if(error){alert("Could not dismiss proposal: "+error.message);return;}
    }
    state.proposals=state.proposals.filter(p=>p.id!==id);localStorage.setItem(STORAGE_KEY,JSON.stringify(state));renderProposalCards();
  }
  function renderProposalCards(){
    const area=$("proposalArea");if(!area)return;
    area.innerHTML="";
    (state.proposals||[]).forEach(p=>{
      const card=document.createElement("div");card.className="proposal-card";
      const title=document.createElement("h3");title.textContent=p.title||"Proposed plan";card.appendChild(title);
      const summary=document.createElement("p");summary.textContent=p.proposal?.summary||"Review the suggested sessions before adding them to your calendar.";card.appendChild(summary);
      (p.proposal?.sessions||[]).forEach(s=>{
        const row=document.createElement("div");row.className="proposal-session";
        row.textContent=`${s.date} · ${s.start_time}–${s.end_time} · ${s.task_title}`;card.appendChild(row);
      });
      const actions=document.createElement("div");actions.className="proposal-actions";
      const approve=document.createElement("button");approve.className="primary-button";approve.textContent="Approve schedule";approve.addEventListener("click",()=>approveProposal(p.id));
      const reject=document.createElement("button");reject.className="secondary-button";reject.textContent="Dismiss";reject.addEventListener("click",()=>rejectProposal(p.id));
      actions.append(approve,reject);card.appendChild(actions);area.appendChild(card);
    });
  }

  function toggleTask(id){const task=state.tasks.find(t=>t.id===id);if(task){task.done=!task.done;saveState();renderAll();}}
  async function deleteTask(id){
    const task=state.tasks.find(t=>t.id===id);
    if(!task)return;
    if(!confirm(`Delete “${task.title}” and remove its planned calendar sessions?`))return;
    state.tasks=state.tasks.filter(t=>t.id!==id);
    state.events=state.events.filter(e=>e.task_id!==id);
    state.proposals=state.proposals.filter(p=>!(p.proposal?.sessions||[]).some(s=>s.task_id===id));
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    renderAll();renderProposalCards();
    if(cloudClient&&currentUser&&cloudReady){
      cloudWriteQueue=cloudWriteQueue.then(async()=>{
        const userId=currentUser.id;
        const {error:eventError}=await cloudClient.from("planner_events").delete().eq("task_id",id).eq("user_id",userId);
        if(eventError)throw eventError;
        const {data:pending,error:pendingError}=await cloudClient.from("planner_proposals").select("id,proposal").eq("user_id",userId).eq("status","pending");
        if(pendingError)throw pendingError;
        const stale=(pending||[]).filter(p=>(p.proposal?.sessions||[]).some(s=>s.task_id===id)).map(p=>p.id);
        if(stale.length){
          const {error}=await cloudClient.from("planner_proposals").update({status:"rejected"}).in("id",stale).eq("user_id",userId);
          if(error)throw error;
        }
        const {error:taskError}=await cloudClient.from("planner_tasks").delete().eq("id",id).eq("user_id",userId);
        if(taskError)throw taskError;
        setCloudStatus("Synced","connected");
      }).catch(error=>{console.error("Task cleanup failed",error);setCloudStatus("Sync error","error");alert("The task was removed here, but cloud cleanup failed. Please check your connection and refresh before deleting anything else.");});
    }
  }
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
    const tasks=state.tasks.filter(t=>t.due&&sameDay(parseLocalDate(t.due),date));
    const events=(state.events||[]).filter(e=>e.starts_at&&sameDay(new Date(e.starts_at),date)).map(e=>({id:e.id,title:e.title,priority:"low",eventType:e.event_type,time:`${new Date(e.starts_at).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})}–${new Date(e.ends_at).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})}`}));
    const recurring=state.recurring.filter(r=>Number(r.day)===date.getDay()).map(r=>({id:r.id,title:r.name,eventType:"fixed_event",time:`${r.start}–${r.end}`}));
    return [...tasks,...recurring,...events];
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
        html+=`<div class="${classes}" data-date="${dateKey(d)}"><div class="calendar-date">${d.getDate()}</div>${tasks.slice(0,3).map(t=>`<span class="calendar-item ${t.eventType==="planned_session"?"session":t.eventType==="fixed_event"?"event":""}">${escapeHTML(t.time?`${t.time} `:"")}${escapeHTML(t.title)}</span>`).join("")}${tasks.length>3?`<span class="calendar-item">+${tasks.length-3} more</span>`:""}</div>`;
      }
      grid.innerHTML=html;
      grid.querySelectorAll("[data-date]").forEach(cell=>cell.addEventListener("click",()=>{currentDate=parseLocalDate(cell.dataset.date);calendarMode="day";renderCalendar();}));
    } else if(calendarMode==="week"){
      grid.className="calendar-grid";const start=startOfWeek(currentDate);let html='<div class="week-view">';
      for(let i=0;i<7;i++){const d=new Date(start);d.setDate(start.getDate()+i);const items=getTaskDateItems(d);html+=`<div class="week-row"><strong>${dayNames[i]}<br><small>${fmtDate(d)}</small></strong><div class="week-events">${items.length?items.map(t=>`<span class="week-chip ${t.eventType==="planned_session"?"session":t.eventType==="fixed_event"?"event":""}">${escapeHTML(t.time?`${t.time} · `:"")}${escapeHTML(t.title)}${t.hours?` · ${t.hours}h`:""}</span>`).join(""):'<span class="muted">No deadlines</span>'}</div></div>`;}
      grid.innerHTML=html+"</div>";
      $("calendarTitle").textContent=`Week of ${fmtDate(start,{month:"short",day:"numeric"})}`;
    } else {
      grid.className="calendar-grid";const items=getTaskDateItems(currentDate);
      grid.innerHTML=`<div class="day-view"><div class="day-row"><strong>${currentDate.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"})}</strong><div class="week-events">${items.length?items.map(t=>`<span class="week-chip ${t.eventType==="planned_session"?"session":t.eventType==="fixed_event"?"event":""}">${escapeHTML(t.time?`${t.time} · `:"")}${escapeHTML(t.title)}${t.hours?` · ${t.hours}h estimated`:""}</span>`).join(""):'<span class="muted">No deadlines or scheduled sessions on this date.</span>'}</div></div></div>`;
      $("calendarTitle").textContent=currentDate.toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric"});
    }
  }
  document.querySelectorAll("[data-calendar-view]").forEach(b=>b.addEventListener("click",()=>{calendarMode=b.dataset.calendarView;renderCalendar();}));
  $("prevMonth").addEventListener("click",()=>{currentDate.setMonth(currentDate.getMonth()-(calendarMode==="day"?0:calendarMode==="week"?0:1));if(calendarMode==="week")currentDate.setDate(currentDate.getDate()-7);if(calendarMode==="day")currentDate.setDate(currentDate.getDate()-1);renderCalendar();});
  $("nextMonth").addEventListener("click",()=>{if(calendarMode==="month")currentDate.setMonth(currentDate.getMonth()+1);else currentDate.setDate(currentDate.getDate()+(calendarMode==="week"?7:1));renderCalendar();});
  $("goToday").addEventListener("click",()=>{currentDate=new Date(today);renderCalendar();});

  let editingRecurringId=null;
  function resetRecurringForm(){
    editingRecurringId=null;
    $("recurringForm").reset();
    $("recurringStart").value="09:00";$("recurringEnd").value="10:00";
    $("recurringWeekdays").disabled=false;
    $("recurringSubmit").textContent="＋ Add commitment";
    $("cancelRecurringEdit").classList.add("hidden");
  }
  function renderRecurring(){
    const list=$("recurringList");
    const sorted=[...state.recurring].sort((a,b)=>Number(a.day)-Number(b.day)||a.start.localeCompare(b.start));
    list.innerHTML=sorted.length?sorted.map(item=>`<div class="recurring-item"><div class="recurring-item-copy"><strong>${escapeHTML(item.name)}</strong><small>${dayNames[Number(item.day)]} · ${escapeHTML(item.start)}–${escapeHTML(item.end)}</small>${item.notes?`<p class="recurring-notes">${escapeHTML(item.notes)}</p>`:""}</div><div class="recurring-item-actions"><button class="secondary-button compact" type="button" data-edit-recurring="${item.id}">Edit</button><button class="delete-button" type="button" data-remove-recurring="${item.id}" aria-label="Remove commitment">×</button></div></div>`).join(""):'<p class="subheading">No recurring commitments added yet.</p>';
    list.querySelectorAll("[data-edit-recurring]").forEach(btn=>btn.addEventListener("click",()=>{
      const item=state.recurring.find(x=>x.id===btn.dataset.editRecurring);if(!item)return;
      editingRecurringId=item.id;
      $("recurringName").value=item.name;$("recurringDay").value=String(item.day);
      $("recurringStart").value=item.start;$("recurringEnd").value=item.end;
      $("recurringNotes").value=item.notes||"";$("recurringWeekdays").checked=false;$("recurringWeekdays").disabled=true;
      $("recurringSubmit").textContent="Save changes";$("cancelRecurringEdit").classList.remove("hidden");
      $("recurringName").focus();
      $("recurringForm").scrollIntoView({behavior:"smooth",block:"nearest"});
    }));
    list.querySelectorAll("[data-remove-recurring]").forEach(btn=>btn.addEventListener("click",()=>{
      const id=btn.dataset.removeRecurring;
      if(!confirm("Remove this recurring commitment?"))return;
      state.recurring=state.recurring.filter(x=>x.id!==id);queueCloudDelete("planner_recurring",id);saveState();
      if(editingRecurringId===id)resetRecurringForm();renderRecurring();renderCalendar();renderMiniCalendar();
    }));
  }
  $("cancelRecurringEdit").addEventListener("click",resetRecurringForm);
  $("recurringForm").addEventListener("submit",e=>{
    e.preventDefault();const name=$("recurringName").value.trim(),start=$("recurringStart").value,end=$("recurringEnd").value,notes=$("recurringNotes").value.trim();
    if(!name||!start||!end||end<=start){alert("Please enter a valid activity and an end time later than the start time.");return;}
    if(editingRecurringId){
      const item=state.recurring.find(x=>x.id===editingRecurringId);
      if(item){item.name=name;item.day=$("recurringDay").value;item.start=start;item.end=end;item.notes=notes;}
    }else{
      const days=$("recurringWeekdays").checked?[1,2,3,4,5]:[Number($("recurringDay").value)];
      for(const day of days)state.recurring.push({id:uid(),name,day:String(day),start,end,notes});
    }
    saveState();resetRecurringForm();renderRecurring();renderCalendar();renderMiniCalendar();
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
  initializeCloud().catch(error=>{console.error("Supabase initialization failed",error);setCloudStatus("Connection error","error");addChatBubble("Supabase could not connect. Check the project URL, public key, and database setup.","assistant",true);});
})();