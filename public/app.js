const $ = id => document.getElementById(id);
let mode = "login";
let games = [];
let selectedGame = null;

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
function showMessage(id, text, ok = false) { const el=$(id); el.textContent=text||""; el.style.color=ok?"#9de7bd":""; }
function setMode(next) {
  mode=next;
  document.querySelectorAll(".tab").forEach(t=>t.classList.toggle("active",t.dataset.tab===mode));
  $("auth-submit").innerHTML = mode==="login" ? 'ENTER RETROVERSE <span>→</span>' : 'CREATE MY ACCOUNT <span>→</span>';
  $("password").autocomplete = mode==="login" ? "current-password" : "new-password";
  showMessage("auth-message","");
}
document.querySelectorAll(".tab").forEach(t=>t.addEventListener("click",()=>setMode(t.dataset.tab)));

async function boot() {
  try {
    const data=await api("/api/auth/me");
    $("user-label").textContent=data.user.email;
    $("logout").classList.remove("hidden");
    $("auth-view").classList.add("hidden");
    $("app-view").classList.remove("hidden");
    await loadGames();
  } catch {
    $("auth-view").classList.remove("hidden");
    $("app-view").classList.add("hidden");
  }
}
$("auth-form").addEventListener("submit",async e=>{
  e.preventDefault(); const btn=$("auth-submit"); btn.disabled=true; showMessage("auth-message","Connecting securely…",true);
  try {
    await api(`/api/auth/${mode}`,{method:"POST",body:JSON.stringify({email:$("email").value,password:$("password").value})});
    $("password").value=""; await boot();
  } catch(err) { showMessage("auth-message",err.message); }
  finally { btn.disabled=false; }
});
$("logout").addEventListener("click",async()=>{await api("/api/auth/logout",{method:"POST"});location.reload();});

async function loadGames() {
  const data=await api("/api/games"); games=data.games; renderGames();
}
function renderGames() {
  const q=$("search").value.toLowerCase(), filter=$("filter").value, sort=$("sort").value;
  let list=games.filter(g=>(g.title+" "+g.file_name+" "+g.system).toLowerCase().includes(q)&&(filter==="all"||g.system===filter));
  if(sort==="newest") list.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  if(sort==="favorites") list.sort((a,b)=>Number(b.favorite)-Number(a.favorite)||a.title.localeCompare(b.title));
  $("game-count").textContent=games.length; $("save-count").textContent=games.filter(g=>g.has_save).length;
  $("games").innerHTML=list.map(g=>`<article class="game-card">
    <div class="game-top"><span class="system-chip">${escapeHtml(g.system)}</span><button class="star" data-star="${g.id}" title="Toggle favorite">${g.favorite?"★":"☆"}</button></div>
    <h3>${escapeHtml(g.title)}</h3><p>${escapeHtml(g.file_name)} · ${formatBytes(g.rom_size)}</p>
    <div class="card-bottom"><span class="save-tag">${g.has_save?"✓ SAVE BACKED UP":"○ NO SAVE BACKUP"}</span><button class="button ghost open-game" data-open="${g.id}">MANAGE →</button></div>
  </article>`).join("");
  $("empty").classList.toggle("hidden",games.length>0);
  $("games").classList.toggle("hidden",list.length===0);
  if(games.length>0&&list.length===0){$("games").innerHTML='<div class="empty"><p>No games match your search.</p></div>';$("games").classList.remove("hidden");}
  document.querySelectorAll("[data-open]").forEach(b=>b.addEventListener("click",()=>openGame(b.dataset.open)));
  document.querySelectorAll("[data-star]").forEach(b=>b.addEventListener("click",()=>favorite(b.dataset.star)));
}
function escapeHtml(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function formatBytes(n){n=Number(n)||0;if(n<1024)return `${n} B`;if(n<1048576)return `${(n/1024).toFixed(1)} KB`;return `${(n/1048576).toFixed(1)} MB`;}
$("search").addEventListener("input",renderGames);$("filter").addEventListener("change",renderGames);$("sort").addEventListener("change",renderGames);
$("add-game").addEventListener("click",()=>openUpload());$("empty-add").addEventListener("click",()=>openUpload());
function openUpload(){$("upload-form").reset();showMessage("upload-message","");$("progress-wrap").classList.add("hidden");$("upload-dialog").showModal();}
$("close-upload").addEventListener("click",()=>$("upload-dialog").close());
$("upload-form").addEventListener("submit",async e=>{
  e.preventDefault();const file=$("rom-file").files[0];if(!file)return;
  const btn=$("upload-submit");btn.disabled=true;$("progress-wrap").classList.remove("hidden");$("progress-bar").style.width="4%";showMessage("upload-message","Preparing secure upload…",true);
  try{
   
const id = crypto.randomUUID();

$("progress-text").textContent = "Uploading game to secure storage…";

const uploaded = await api(
  `/api/uploads/direct?gameId=${encodeURIComponent(id)}&kind=rom&fileName=${encodeURIComponent(file.name)}`,
  {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file
  }
);

$("progress-bar").style.width = "90%";

await api("/api/games", {
  method: "POST",
  body: JSON.stringify({
    id,
    title: $("game-title").value,
    system: $("game-system").value,
    fileName: file.name,
    romKey: uploaded.key,
    romSize: file.size
  })
});

$("progress-bar").style.width = "100%";
showMessage("upload-message", "Game added to your private vault.", true);
await loadGames();
setTimeout(() => $("upload-dialog").close(), 700);

} catch (err) {
  showMessage("upload-message", err.message);
} finally {
  btn.disabled = false;
}
});

async function favorite(id){const g=games.find(x=>x.id===id);try{await api(`/api/games/${id}/favorite`,{method:"PATCH",body:JSON.stringify({favorite:!g.favorite})});await loadGames();}catch(e){alert(e.message);}}
function openGame(id){
  selectedGame=games.find(g=>g.id===id);if(!selectedGame)return;
  $("detail-title").textContent=selectedGame.title;
  $("detail-meta").innerHTML=`<b>System:</b> ${escapeHtml(selectedGame.system)}<br><b>ROM:</b> ${escapeHtml(selectedGame.file_name)} (${formatBytes(selectedGame.rom_size)})<br><b>Save backup:</b> ${selectedGame.has_save?escapeHtml(selectedGame.save_file_name)+" ("+formatBytes(selectedGame.save_size)+")":"Not uploaded yet"}`;
  $("toggle-favorite").textContent=selectedGame.favorite?"★ FAVORITED":"☆ FAVORITE";
  $("detail-message").textContent="";$("game-dialog").showModal();
}
$("close-game").addEventListener("click",()=>$("game-dialog").close());
$("save-file").addEventListener("change",async e=>{
  const file=e.target.files[0];if(!file||!selectedGame)return;
  try{
    if(!file.name.toLowerCase().endsWith(".sav"))throw new Error("Choose a .sav file.");
    showMessage("detail-message","Uploading save backup…",true);
    const signed=await api("/api/uploads/sign",{method:"POST",body:JSON.stringify({gameId:selectedGame.id,kind:"save",fileName:file.name,contentType:"application/octet-stream",size:file.size})});
    const put=await fetch(signed.url,{method:"PUT",headers:{"Content-Type":"application/octet-stream"},body:file});
    if(!put.ok)throw new Error("Save upload failed. Check storage CORS settings.");
    await api(`/api/games/${selectedGame.id}/save`,{method:"POST",body:JSON.stringify({key:signed.key,fileName:file.name,size:file.size})});
    showMessage("detail-message","Save backup uploaded successfully.",true);await loadGames();openGame(selectedGame.id);
  }catch(err){showMessage("detail-message",err.message);}
  finally{e.target.value="";}
});
async function download(kind){
  try{const d=await api(`/api/games/${selectedGame.id}/file/${kind}`);window.location.href=d.url;}
  catch(e){showMessage("detail-message",e.message);}
}

$("download-rom").addEventListener("click", () => download("rom"));

$("download-save").addEventListener("click", () => download("save"));

$("toggle-favorite").addEventListener("click", async () => {
  try {
    await api(`/api/games/${selectedGame.id}/favorite`, {
      method: "PATCH",
      body: JSON.stringify({ favorite: !selectedGame.favorite })
    });

    await loadGames();
    openGame(selectedGame.id);
  } catch (e) {
    showMessage("detail-message", e.message);
  }
});

// Launch Nintendo DS games in EmulatorJS.
$("play-game").addEventListener("click", () => {
  if (!selectedGame) return;

  const isDS =
    String(selectedGame.system).toLowerCase() === "ds" ||
    /\.nds$/i.test(selectedGame.file_name || "");

  if (!isDS) {
    showMessage(
      "detail-message",
      "This player currently supports Nintendo DS games only."
    );
    return;
  }

  const playerUrl =
    `/emulator.html?id=${encodeURIComponent(selectedGame.id)}`;

  const playerWindow = window.open(playerUrl, "_blank");

  if (!playerWindow) {
    showMessage(
      "detail-message",
      "Please allow pop-ups for RETROVERSE."
    );
  }
});

boot();

