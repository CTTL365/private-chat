// Set this to your deployed Cloudflare Worker URL after deployment.
const API_BASE = "https://private-chat-api.ccuchess.workers.dev";
const $ = id => document.getElementById(id);
const roomList = $("room-list"), roomTitle = $("room-title"), roomSubtitle = $("room-subtitle");
const lockedView = $("locked-view"), gateTitle = $("gate-title"), gateCopy = $("gate-copy"), gateError = $("gate-error");
const loginForm = $("login-form"), passwordInput = $("room-password"), nameInput = $("display-name");
const chatWindow = $("chat-window"), composer = $("composer"), messageInput = $("message-input");
const uploadStatus = $("upload-status"), addDialog = $("add-room-dialog");
let rooms = [], selectedRoom = null, sessionToken = null, displayName = "Agent Blackcat", lastMessageId = 0, pollHandle = null;
let pendingAttachment = null;
const attachmentUrls = new Set();
const ATTACHMENT_PREFIX = "[[velochat-file:";
const MAX_FILE_SIZE = 25 * 1024 * 1024;

async function api(path, options = {}, token = sessionToken) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(API_BASE + path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
async function uploadAttachment(file, token) {
  const response = await fetch(API_BASE + "/api/files?name=" + encodeURIComponent(file.name), {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": file.type || "application/octet-stream" },
    body: file
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "File upload failed.");
  return data;
}
function node(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; }
function displayLabel(value) {
  return value.replace(/\bHriday\b/gi, "Agent Blackcat").replace(/\bHiya\b/gi, "Agent Eagle");
}
function renderTextWithLinks(text) {
  const paragraph = node("p","message-text");
  const urlPattern = /https?:\/\/[^\s<]+/gi;
  let start = 0;
  for (const match of text.matchAll(urlPattern)) {
    if (match.index > start) paragraph.append(document.createTextNode(text.slice(start, match.index)));
    const rawUrl = match[0];
    const trailing = rawUrl.match(/[),.!?;:]+$/)?.[0] || "";
    const urlText = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    if (!urlText) continue;
    const link = node("a","message-link",urlText);
    link.href = urlText;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    paragraph.append(link);
    if (trailing) paragraph.append(document.createTextNode(trailing));
    start = match.index + rawUrl.length;
  }
  if (start < text.length) paragraph.append(document.createTextNode(text.slice(start)));
  return paragraph;
}
function stopPolling() { if (pollHandle) clearInterval(pollHandle); pollHandle = null; }
function clearAttachmentUrls() { attachmentUrls.forEach(url => URL.revokeObjectURL(url)); attachmentUrls.clear(); }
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
    const copy = node("span","room-copy"); copy.append(node("strong","",displayLabel(room.name)),node("small","","Password required"));
    button.append(copy); button.addEventListener("click",()=>chooseRoom(room)); roomList.append(button);
  });
}
async function loadRooms() {
  try { const data = await api("/api/rooms"); rooms = data.rooms || []; renderRooms(); }
  catch (error) { roomList.textContent = "Couldn't connect to the chat server."; showLocked("Server not ready",error.message,false); }
}
function chooseRoom(room) {
  stopPolling(); selectedRoom = room; sessionToken = null; lastMessageId = 0;
  clearAttachmentUrls(); pendingAttachment = null; $("file-input").value = ""; addFileButtonState();
  renderRooms();
  roomTitle.textContent = displayLabel(room.name); roomSubtitle.textContent = "Enter this room’s password to continue";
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
    roomSubtitle.textContent = "Unlocked · " + displayLabel(displayName);
    chatWindow.replaceChildren(); await fetchMessages(); pollHandle = setInterval(fetchMessages,2500); messageInput.focus();
  } catch (error) { gateError.textContent = error.message; }
  finally { button.disabled = false; }
});
function renderMessage(message) {
  const sender = displayLabel(message.sender);
  const article = node("article","message" + (sender === displayLabel(displayName) ? " my-message" : ""));
  const sentAt = new Date(Number.isFinite(Number(message.createdAt)) ? Number(message.createdAt) : message.createdAt);
  const validSentAt = Number.isNaN(sentAt.getTime()) ? new Date() : sentAt;
  const time = node("time","message-time",validSentAt.toLocaleString([], {year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}));
  time.dateTime = validSentAt.toISOString();
  const meta = node("div","message-meta"); meta.append(node("span","sender-name",sender),time);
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
  if (content) article.append(renderTextWithLinks(content));
  if (attachment && attachment.name && (attachment.dataUrl || attachment.key)) {
    const image = /^image\/(png|jpeg|gif|webp)$/i.test(attachment.type || "") ? node("img","message-image") : null;
    if (image) { image.alt = attachment.name; article.append(image); }
    const card = node("div","file-card");
    card.append(node("span","file-icon","📎"));
    const details = node("div","file-details");
    details.append(node("strong","",attachment.name),node("small","",formatBytes(attachment.size || 0)));
    const download = node("a","file-download","Download"); download.download = attachment.name;
    if (attachment.dataUrl) {
      download.href = attachment.dataUrl;
      if (image && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(attachment.dataUrl)) image.src = attachment.dataUrl;
    } else {
      download.setAttribute("aria-disabled","true");
      loadAttachment(attachment.key, sessionToken, image, download);
    }
    card.append(details,download); article.append(card);
  }
  chatWindow.append(article);
  while (chatWindow.childElementCount > 500) chatWindow.firstElementChild?.remove();
  chatWindow.scrollTop = chatWindow.scrollHeight;
}
async function loadAttachment(key, token, image, download) {
  try {
    const response = await fetch(API_BASE + "/api/files?key=" + encodeURIComponent(key), { headers: { Authorization: "Bearer " + token } });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Could not load this file.");
    }
    const url = URL.createObjectURL(await response.blob());
    if (token !== sessionToken) { URL.revokeObjectURL(url); return; }
    attachmentUrls.add(url);
    download.href = url;
    download.removeAttribute("aria-disabled");
    if (image) image.src = url;
  } catch (error) {
    if (token === sessionToken) {
      download.textContent = "Unavailable";
      uploadStatus.textContent = error.message;
    }
  }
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
  event.preventDefault(); const content = messageInput.value.trim(), file = pendingAttachment;
  if ((!content && !file) || !sessionToken || !selectedRoom) return;
  const token = sessionToken, roomId = selectedRoom.id;
  const send = $("send-btn"); send.disabled = true;
  try {
    let attachment = null;
    if (file) {
      uploadStatus.textContent = "Uploading " + file.name + "…";
      attachment = await uploadAttachment(file, token);
    }
    if (sessionToken !== token || !selectedRoom || selectedRoom.id !== roomId) return;
    await api("/api/messages",{method:"POST",body:JSON.stringify({content,sender:displayName,attachment})},token);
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
  pendingAttachment = null;
  addFileButtonState();
  if (file.size > MAX_FILE_SIZE) {
    uploadStatus.textContent = "Choose a file smaller than 25 MB.";
    event.target.value = "";
    return;
  }
  pendingAttachment = file;
  addFileButtonState();
  event.target.value = "";
});
function resizeInput() { messageInput.style.height="auto"; messageInput.style.height=Math.min(messageInput.scrollHeight,105)+"px"; }
messageInput.addEventListener("input",resizeInput);
messageInput.addEventListener("keydown",event=>{ if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();composer.requestSubmit();} });
function lockRoom(reason="Room locked.") {
  stopPolling(); sessionToken=null; lastMessageId=0; clearAttachmentUrls(); pendingAttachment=null; $("file-input").value=""; addFileButtonState(); chatWindow.replaceChildren();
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