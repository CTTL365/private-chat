// Set this to your deployed Cloudflare Worker URL after deployment.
const API_BASE = "https://private-chat-api.ccuchess.workers.dev";
const $ = id => document.getElementById(id);
const roomList = $("room-list"), roomTitle = $("room-title"), roomSubtitle = $("room-subtitle");
const lockedView = $("locked-view"), gateTitle = $("gate-title"), gateCopy = $("gate-copy"), gateError = $("gate-error");
const loginForm = $("login-form"), passwordInput = $("room-password"), nameInput = $("display-name"), accountPasswordInput = $("account-password");
const chatWindow = $("chat-window"), composer = $("composer"), messageInput = $("message-input");
const uploadStatus = $("upload-status"), addDialog = $("add-room-dialog"), addMemberDialog = $("add-member-dialog");
const clearHistoryButton = $("clear-history-btn");
let rooms = [], selectedRoom = null, sessionToken = null, memberId = null, displayName = "Agent Black Cat", lastMessageId = 0, lastChangeId = 0, lastClearThrough = 0, pollHandle = null, messageGeneration = 0, pinnedMessageIds = new Set();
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
  return value.replace(/\bHriday\b/gi, "Agent Black Cat").replace(/\bAgent Blackcat\b/gi, "Agent Black Cat").replace(/\bHiya\b/gi, "Agent Eagle");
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
  clearHistoryButton.hidden = true;
  gateTitle.textContent = title; gateCopy.textContent = copy; loginForm.hidden = !needsPassword;
  gateError.textContent = ""; passwordInput.value = ""; accountPasswordInput.value = "";
}
function renderRooms() {
  roomList.replaceChildren();
  if (!rooms.length) { roomList.append(node("p","muted small","No rooms yet. An admin can create the first one.")); return; }
  rooms.forEach(room => {
    const button = node("button","room-card" + (selectedRoom && selectedRoom.id === room.id ? " active" : ""));
    button.type = "button"; button.append(node("span","room-icon","💬"));
    const copy = node("span","room-copy"); copy.append(node("strong","",displayLabel(room.name)),node("small","","Room and account passwords required"));
    button.append(copy); button.addEventListener("click",()=>chooseRoom(room)); roomList.append(button);
  });
}
async function loadRooms() {
  try { const data = await api("/api/rooms"); rooms = data.rooms || []; renderRooms(); }
  catch (error) { roomList.textContent = "Couldn't connect to the chat server."; showLocked("Server not ready",error.message,false); }
}
function chooseRoom(room) {
  stopPolling(); messageGeneration++; selectedRoom = room; sessionToken = null; memberId = null; lastMessageId = 0; lastChangeId = 0; lastClearThrough = 0;
  pinnedMessageIds = new Set(); $("pinned-messages").replaceChildren(); $("pinned-messages").hidden = true;
  clearAttachmentUrls(); pendingAttachment = null; $("file-input").value = ""; addFileButtonState();
  renderRooms();
  roomTitle.textContent = displayLabel(room.name); roomSubtitle.textContent = "Sign in with the room and account passwords";
  showLocked("This room is locked.", "Enter the room password and your personal account password to continue.", true);
  passwordInput.focus();
}
loginForm.addEventListener("submit", async event => {
  event.preventDefault(); if (!selectedRoom) return;
  const button = loginForm.querySelector("button"); button.disabled = true; gateError.textContent = "Checking password…";
  try {
    const data = await api("/api/login",{method:"POST",body:JSON.stringify({roomId:selectedRoom.id,password:passwordInput.value,name:nameInput.value.trim(),memberPassword:accountPasswordInput.value})});
    sessionToken = data.token; memberId = data.memberId; displayName = data.name; passwordInput.value = ""; accountPasswordInput.value = "";
    messageGeneration++; lastClearThrough = Number(data.clearThrough) || 0; lastMessageId = lastClearThrough; lastChangeId = Number(data.changeCursor) || 0; pinnedMessageIds = new Set();
    lockedView.hidden = true; chatWindow.hidden = false; composer.hidden = false;
    clearHistoryButton.hidden = false;
    roomSubtitle.textContent = "Unlocked · " + displayLabel(displayName);
    chatWindow.replaceChildren(); await fetchMessages(); pollHandle = setInterval(fetchMessages,2500); messageInput.focus();
  } catch (error) { gateError.textContent = error.message; }
  finally { button.disabled = false; }
});
function renderMessage(message, append = true) {
  const sender = displayLabel(message.sender);
  const isMine = String(message.memberId) === String(memberId);
  const article = node("article","message" + (isMine ? " my-message" : ""));
  article.dataset.messageId = String(message.id);
  const sentAt = new Date(Number.isFinite(Number(message.createdAt)) ? Number(message.createdAt) : message.createdAt);
  const validSentAt = Number.isNaN(sentAt.getTime()) ? new Date() : sentAt;
  const time = node("time","message-time",validSentAt.toLocaleString([], {year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}));
  time.dateTime = validSentAt.toISOString();
  const isPinned = pinnedMessageIds.has(Number(message.id));
  const pinStatus = node("span","message-pin-status","Pinned"); pinStatus.hidden = !isPinned;
  const meta = node("div","message-meta"); meta.append(node("span","sender-name",sender),time,pinStatus);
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
  article.dataset.messageContent = content;
  const actions = node("div","message-actions");
  if (isMine) {
    const editButton = node("button","message-action","Edit");
    editButton.type = "button";
    editButton.addEventListener("click", () => startMessageEdit(article, message, Boolean(attachment), actions));
    const deleteButton = node("button","message-action","Delete");
    deleteButton.type = "button";
    deleteButton.addEventListener("click", () => deleteMessage(message.id, article, deleteButton));
    actions.append(editButton, deleteButton);
  }
  const pinButton = node("button","message-action message-pin-button",isPinned ? "Unpin" : "Pin");
  pinButton.type = "button";
  pinButton.setAttribute("aria-label",isPinned ? "Unpin message" : "Pin message");
  pinButton.setAttribute("aria-pressed",String(isPinned));
  pinButton.addEventListener("click",() => toggleMessagePin(message.id,article,pinButton));
  actions.append(pinButton);
  article.append(actions);
  if (append) {
    chatWindow.append(article);
    while (chatWindow.childElementCount > 500) chatWindow.firstElementChild?.remove();
    chatWindow.scrollTop = chatWindow.scrollHeight;
  }
  return article;
}
function updateMessagePin(article, isPinned) {
  article.classList.toggle("is-pinned",isPinned);
  const status = article.querySelector(".message-pin-status");
  if (status) status.hidden = !isPinned;
  const button = article.querySelector(".message-pin-button");
  if (button) {
    button.textContent = isPinned ? "Unpin" : "Pin";
    button.setAttribute("aria-label",isPinned ? "Unpin message" : "Pin message");
    button.setAttribute("aria-pressed",String(isPinned));
  }
}
function renderPinnedMessages(messages) {
  const panel = $("pinned-messages");
  panel.replaceChildren();
  if (!messages.length) {
    panel.hidden = true;
    return;
  }
  panel.append(node("strong","pinned-heading","Pinned messages"));
  messages.forEach(message => {
    const item = node("div","pinned-message");
    item.append(node("strong","",displayLabel(message.sender)),node("span","",message.preview || ""));
    panel.append(item);
  });
  panel.hidden = false;
}
async function toggleMessagePin(id, article, button) {
  if (!sessionToken) return;
  const token = sessionToken, generation = messageGeneration, messageId = Number(id);
  const pinned = !pinnedMessageIds.has(messageId);
  button.disabled = true;
  try {
    await api("/api/messages/" + encodeURIComponent(id) + "/pin",{method:"POST",body:JSON.stringify({pinned})},token);
    if (token !== sessionToken || generation !== messageGeneration) return;
    if (pinned) pinnedMessageIds.add(messageId);
    else pinnedMessageIds.delete(messageId);
    updateMessagePin(article,pinned);
    uploadStatus.textContent = "";
  } catch (error) {
    if (token === sessionToken) uploadStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
function startMessageEdit(article, message, hasAttachment, actions) {
  const editor = node("form","message-editor");
  const textarea = node("textarea","message-edit-input");
  textarea.value = article.dataset.messageContent || "";
  textarea.maxLength = 4000;
  textarea.setAttribute("aria-label","Edit message");
  const controls = node("div","message-edit-controls");
  const cancel = node("button","message-action","Cancel");
  cancel.type = "button";
  const save = node("button","message-action","Save");
  save.type = "submit";
  controls.append(cancel, save);
  editor.append(textarea, controls);
  const originalText = article.querySelector(".message-text");
  if (originalText) originalText.replaceWith(editor);
  else article.insertBefore(editor, article.querySelector(".message-image, .file-card") || actions);
  actions.hidden = true;
  cancel.addEventListener("click", () => {
    if (originalText) editor.replaceWith(originalText);
    else editor.remove();
    actions.hidden = false;
  });
  editor.addEventListener("submit", async event => {
    event.preventDefault();
    const content = textarea.value.trim();
    if (!content && !hasAttachment) {
      uploadStatus.textContent = "A message can't be empty.";
      return;
    }
    save.disabled = true;
    try {
      await api("/api/messages/" + encodeURIComponent(message.id), {
        method: "PATCH",
        body: JSON.stringify({ content })
      });
      if (content) editor.replaceWith(renderTextWithLinks(content));
      else editor.remove();
      article.dataset.messageContent = content;
      actions.hidden = false;
      uploadStatus.textContent = "";
    } catch (error) {
      uploadStatus.textContent = error.message;
      save.disabled = false;
    }
  });
  textarea.focus();
}
async function deleteMessage(id, article, button) {
  if (!confirm("Delete this message? This can't be undone.")) return;
  button.disabled = true;
  try {
    await api("/api/messages/" + encodeURIComponent(id), { method: "DELETE" });
    article.remove();
    uploadStatus.textContent = "";
  } catch (error) {
    uploadStatus.textContent = error.message;
    button.disabled = false;
  }
}
function applyMessageChange(change) {
  const existing = [...chatWindow.querySelectorAll(".message")].find(article => article.dataset.messageId === String(change.messageId));
  if (!existing) return;
  if (change.action === "delete" || !change.id) {
    existing.remove();
    return;
  }
  const wasAtBottom = chatWindow.scrollHeight - chatWindow.scrollTop - chatWindow.clientHeight < 40;
  const scrollTop = chatWindow.scrollTop;
  const replacement = renderMessage(change, false);
  existing.replaceWith(replacement);
  chatWindow.scrollTop = wasAtBottom ? chatWindow.scrollHeight : scrollTop;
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
  const token = sessionToken, generation = messageGeneration;
  try {
    const data = await api("/api/messages?after="+lastMessageId+"&changesAfter="+lastChangeId, {}, token);
    if (token !== sessionToken || generation !== messageGeneration) return;
    const clearThrough = Number(data.clearThrough) || 0;
    if (clearThrough > lastClearThrough) {
      lastClearThrough = clearThrough; lastMessageId = clearThrough; pinnedMessageIds = new Set(); clearAttachmentUrls(); chatWindow.replaceChildren();
      $("pinned-messages").replaceChildren(); $("pinned-messages").hidden = true;
      return;
    }
    const pinnedMessages = data.pinnedMessages || [];
    pinnedMessageIds = new Set(pinnedMessages.map(message => Number(message.id)).filter(Number.isSafeInteger));
    renderPinnedMessages(pinnedMessages);
    chatWindow.querySelectorAll(".message").forEach(article => updateMessagePin(article,pinnedMessageIds.has(Number(article.dataset.messageId))));
    (data.messages || []).forEach(message => { renderMessage(message); lastMessageId = Math.max(lastMessageId,message.id); });
    (data.changes || []).forEach(change => { applyMessageChange(change); lastChangeId = Math.max(lastChangeId,change.eventId); });
  } catch (error) {
    if (token !== sessionToken) return;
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
    await api("/api/messages",{method:"POST",body:JSON.stringify({content,attachment})},token);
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
  stopPolling(); messageGeneration++; sessionToken=null; memberId=null; lastMessageId=0; lastChangeId=0; lastClearThrough=0; pinnedMessageIds=new Set(); $("pinned-messages").replaceChildren(); $("pinned-messages").hidden=true; clearAttachmentUrls(); pendingAttachment=null; $("file-input").value=""; addFileButtonState(); chatWindow.replaceChildren();
  roomSubtitle.textContent="Locked"; showLocked("This room is locked.",reason,true);
}
$("lock-btn").addEventListener("click",()=>lockRoom());
$("clear-history-btn").addEventListener("click",async()=>{
  if (!sessionToken || !memberId || !confirm("Clear all messages from your account on all your devices? Other participants will still see their history.")) return;
  const token=sessionToken, account=memberId;
  clearHistoryButton.disabled=true; stopPolling(); messageGeneration++;
  try {
    const data=await api("/api/history/clear",{method:"POST"},token);
    if (token!==sessionToken || account!==memberId) return;
    lastMessageId=Number(data.clearedThrough)||0; lastClearThrough=lastMessageId; lastChangeId=Number(data.changesThrough)||0; pinnedMessageIds=new Set(); $("pinned-messages").replaceChildren(); $("pinned-messages").hidden=true; clearAttachmentUrls(); chatWindow.replaceChildren();
    uploadStatus.textContent="Your history was cleared. Other participants can still see theirs.";
  } catch(error) {
    if (token===sessionToken) uploadStatus.textContent=error.message;
  } finally {
    clearHistoryButton.disabled=false;
    if (token===sessionToken) pollHandle=setInterval(fetchMessages,2500);
  }
});
$("add-room-open").addEventListener("click",()=>{
  $("create-room-status").textContent="";
  const firstRoom=rooms.length===0;
  $("admin-key").hidden=firstRoom; $("admin-key").required=!firstRoom; $("admin-key").previousElementSibling.hidden=firstRoom;
  addDialog.querySelector(".modal-heading h2").textContent=firstRoom?"Create your first room":"Add a private room";
  addDialog.showModal();
});
$("close-modal").addEventListener("click",()=>addDialog.close());
$("add-member-open").addEventListener("click",()=>{
  const select=$("member-room");
  select.replaceChildren();
  rooms.forEach(room=>{
    const option=node("option","",displayLabel(room.name));
    option.value=room.id;
    select.append(option);
  });
  if(selectedRoom) select.value=selectedRoom.id;
  $("member-create-status").textContent=""; $("member-create-status").classList.remove("success");
  addMemberDialog.showModal();
});
$("close-member-modal").addEventListener("click",()=>addMemberDialog.close());
$("add-member-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const form=event.currentTarget, status=$("member-create-status"), button=form.querySelector("button[type=submit]");
  button.disabled=true; status.textContent="Creating account…";
  try {
    const roomPassword=$("member-room-password").value;
    if(roomPassword!==$("member-room-password-confirm").value) throw new Error("The room password entries don't match.");
    const response=await fetch(API_BASE+"/api/admin/members",{
      method:"POST",
      headers:{"Content-Type":"application/json","X-Admin-Key":$("member-admin-key").value},
      body:JSON.stringify({roomId:$("member-room").value,name:$("member-name").value,roomPassword,password:$("member-password").value})
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(data.error||"Could not create account.");
    status.textContent=displayLabel(data.member.name)+" account created. Keep its personal password safe; it can't be recovered."; status.classList.add("success");
    $("member-admin-key").value="";
    $("member-room-password").value="";
    $("member-room-password-confirm").value="";
    $("member-password").value="";
  } catch(error) {
    status.textContent=error.message; status.classList.remove("success");
  } finally {
    button.disabled=false;
  }
});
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