// Set this to your deployed Cloudflare Worker URL after deployment.
const API_BASE = "https://private-chat-api.ccuchess.workers.dev";
const $ = id => document.getElementById(id);
const roomList = $("room-list"), roomTitle = $("room-title"), roomSubtitle = $("room-subtitle");
const lockedView = $("locked-view"), gateTitle = $("gate-title"), gateCopy = $("gate-copy"), gateError = $("gate-error");
const loginForm = $("login-form"), passwordInput = $("room-password"), nameInput = $("display-name");
const chatWindow = $("chat-window"), composer = $("composer"), messageInput = $("message-input");
const uploadStatus = $("upload-status"), addDialog = $("add-room-dialog");
let rooms = [], selectedRoom = null, sessionToken = null, displayName = "Hriday", lastMessageId = 0, pollHandle = null;
let pendingAttachment = null;
let attachmentReadGeneration = 0;
const ATTACHMENT_PREFIX = "[[velochat-file:";

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (sessionToken) headers.Authorization = "Bearer " + sessionToken;
  const response = await fetch(API_BASE + path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function node(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; }
function stopPolling() { if (pollHandle) clearInterval(pollHandle); pollHandle = null; }
function showLocked(title, copy, needsPassword) {
  lockedView.hidden = false; chatWindow.hidden = true; composer.hidden = true;
  gateTitle.textContent = title; gateCopy.textContent = copy; loginForm.hidden = !needsPassword;
  gateError.textContent = ""; passwordInput.value = "";
}
function renderRooms() {
  roomList.replaceChildren();
  if (!rooms.length) { roomList.append(node("p","muted small","No rooms yet. An admin can create the first one.")); return; }
  rooms.forEach(room => {
    const button = node("button","room-card" + (selectedRoom && selectedRoom.id === room.id ? " active" : ""));
    button.type = "button"; button.append(node("span","room-icon","💬"));
    const copy = node("span","room-copy"); copy.append(node("strong","",room.name),node("small","","Password required"));
    button.append(copy); button.addEventListener("click",()=>chooseRoom(room)); roomList.append(button);
  });
}
async function loadRooms() {
  try { const data = await api("/api/rooms"); rooms = data.rooms || []; renderRooms(); }
  catch (error) { roomList.textContent = "Couldn't connect to the chat server."; showLocked("Server not ready",error.message,false); }
}
function chooseRoom(room) {
  stopPolling(); selectedRoom = room; sessionToken = null; lastMessageId = 0;
  attachmentReadGeneration++; pendingAttachment = null; $("file-input").value = ""; addFileButtonState();
  renderRooms();
  roomTitle.textContent = room.name; roomSubtitle.textContent = "Enter this room’s password to continue";
  showLocked("This room is locked.", "Only someone with this room’s password can open the conversation.", true);
  passwordInput.focus();
}
loginForm.addEventListener("submit", async event => {
  event.preventDefault(); if (!selectedRoom) return;
  const button = loginForm.querySelector("button"); button.disabled = true; gateError.textContent = "Checking password…";
  try {
    const data = await api("/api/login",{method:"POST",body:JSON.stringify({roomId:selectedRoom.id,password:passwordInput.value,name:nameInput.value.trim() || "Guest"})});
    sessionToken = data.token; displayName = data.name; passwordInput.value = "";
    lockedView.hidden = true; chatWindow.hidden = false; composer.hidden = false;
    roomSubtitle.textContent = "Unlocked · " + displayName;
    chatWindow.replaceChildren(); await fetchMessages(); pollHandle = setInterval(fetchMessages,2500); messageInput.focus();
  } catch (error) { gateError.textContent = error.message; }
  finally { button.disabled = false; }
});
function renderMessage(message) {
  const article = node("article","message" + (message.sender === displayName ? " my-message" : ""));
  const sentAt = new Date(message.createdAt);
  const time = node("time","message-time",sentAt.toLocaleString([], {year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}));
  time.dateTime = sentAt.toISOString();
  const meta = node("div","message-meta"); meta.append(node("span","sender-name",message.sender),time);
  article.append(meta);
  let content = message.content;
  let attachment = null;
  if (content && content.startsWith(ATTACHMENT_PREFIX)) {
    const end = content.indexOf("]]");
    if (end !== -1) {
      try {
        attachment = JSON.parse(content.slice(ATTACHMENT_PREFIX.length, end));
        attachment.name = decodeURIComponent(attachment.name);
        content = content.slice(end + 2);
      } catch (_) { attachment = null; }
    }
  }
  if (content) article.append(node("p","message-text",content));
  if (attachment && attachment.name && attachment.dataUrl) {
    if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(attachment.dataUrl)) {
      const image = node("img","message-image"); image.src = attachment.dataUrl; image.alt = attachment.name; article.append(image);
    }
    const card = node("div","file-card");
    card.append(node("span","file-icon","📎"));
    const details = node("div","file-details");
    details.append(node("strong","",attachment.name),node("small","",formatBytes(attachment.size || 0)));
    const download = node("a","file-download","Download"); download.href = attachment.dataUrl; download.download = attachment.name;
    card.append(details,download); article.append(card);
  }
  chatWindow.append(article); chatWindow.scrollTop = chatWindow.scrollHeight;
}
function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B","KB","MB","GB"]; const index = Math.min(Math.floor(Math.log(bytes)/Math.log(1024)), units.length-1);
  return (bytes / Math.pow(1024,index)).toFixed(index ? 1 : 0)+" "+units[index];
}
async function fetchMessages() {
  if (!sessionToken) return;
  try {
    const data = await api("/api/messages?after="+lastMessageId);
    (data.messages || []).forEach(message => { renderMessage(message); lastMessageId = Math.max(lastMessageId,message.id); });
  } catch (error) {
    if (error.message.includes("session expired")) { lockRoom(error.message); }
    else uploadStatus.textContent = error.message;
  }
}
composer.addEventListener("submit", async event => {
  event.preventDefault(); const content = messageInput.value.trim(); if ((!content && !pendingAttachment) || !sessionToken) return;
  const send = $("send-btn"); send.disabled = true;
  try {
    await api("/api/messages",{method:"POST",body:JSON.stringify({content,sender:displayName,attachment:pendingAttachment})});
    messageInput.value = ""; pendingAttachment = null; addFileButtonState(); resizeInput(); await fetchMessages();
  }
  catch(error) { uploadStatus.textContent = error.message; }
  finally { send.disabled = false; messageInput.focus(); }
});
function addFileButtonState() {
  const button = $("attach-btn");
  button.title = pendingAttachment ? "Attached: " + pendingAttachment.name : "Attach a file";
  button.setAttribute("aria-label", button.title);
  uploadStatus.textContent = pendingAttachment ? "Attached " + pendingAttachment.name : "";
}
$("attach-btn").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", event => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const readGeneration = ++attachmentReadGeneration;
  pendingAttachment = null;
  addFileButtonState();
  if (file.size > 750 * 1024) {
    uploadStatus.textContent = "Choose a file smaller than 750 KB.";
    event.target.value = "";
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (readGeneration !== attachmentReadGeneration) return;
    pendingAttachment = { name: file.name.slice(0, 120), type: file.type || "application/octet-stream", size: file.size, dataUrl: String(reader.result) };
    addFileButtonState();
  };
  reader.onerror = () => {
    if (readGeneration !== attachmentReadGeneration) return;
    uploadStatus.textContent = "Could not read that file.";
  };
  reader.readAsDataURL(file);
  event.target.value = "";
});
function resizeInput() { messageInput.style.height="auto"; messageInput.style.height=Math.min(messageInput.scrollHeight,105)+"px"; }
messageInput.addEventListener("input",resizeInput);
messageInput.addEventListener("keydown",event=>{ if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();composer.requestSubmit();} });
function lockRoom(reason="Room locked.") {
  stopPolling(); sessionToken=null; lastMessageId=0; attachmentReadGeneration++; pendingAttachment=null; $("file-input").value=""; addFileButtonState(); chatWindow.replaceChildren();
  roomSubtitle.textContent="Locked"; showLocked("This room is locked.",reason,true);
}
$("lock-btn").addEventListener("click",()=>lockRoom());
$("add-room-open").addEventListener("click",()=>{
  $("create-room-status").textContent="";
  const firstRoom=rooms.length===0;
  $("admin-key").hidden=firstRoom; $("admin-key").required=!firstRoom; $("admin-key").previousElementSibling.hidden=firstRoom;
  addDialog.querySelector(".modal-heading h2").textContent=firstRoom?"Create your first room":"Add a private room";
  addDialog.showModal();
});
$("close-modal").addEventListener("click",()=>addDialog.close());
$("add-room-form").addEventListener("submit",async event=>{
  event.preventDefault(); const status=$("create-room-status"), button=event.currentTarget.querySelector("button[type=submit]"); button.disabled=true; status.textContent="Creating room…";
  try {
    const firstRoom = rooms.length === 0;
    const data=await fetch(API_BASE+(firstRoom?"/api/setup":"/api/admin/rooms"),{method:"POST",headers:{"Content-Type":"application/json",...(!firstRoom?{"X-Admin-Key":$("admin-key").value}:{})},body:JSON.stringify({name:$("new-room-name").value,password:$("new-room-password").value})}).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error||"Could not create room.");return d;});
    $("admin-key").value=""; $("new-room-name").value=""; $("new-room-password").value=""; addDialog.close(); await loadRooms(); const room=rooms.find(x=>x.id===data.room.id); if(room) chooseRoom(room);
  } catch(error) { status.textContent=error.message; }
  finally { button.disabled=false; }
});
$("lock-btn").hidden=false;
loadRooms();