const firebaseConfig = {
  apiKey: "AIzaSyCRaMuxzfjqf0TEbS_YIQdJ3DLUAZ4S6So",
  authDomain: "our-private-space-589d7.firebaseapp.com",
  databaseURL: "https://our-private-space-589d7-default-rtdb.firebaseio.com",
  projectId: "our-private-space-589d7",
  storageBucket: "our-private-space-589d7.firebasestorage.app",
  messagingSenderId: "1059054384997",
  appId: "1:1059054384997:web:6b9a8f4fbe26e0f073d38c",
  measurementId: "G-1W0ELKPN3T"
};

if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
const database = firebase.database();
const storage = firebase.storage();

const chatWindow = document.getElementById("chat-window");
const messageInput = document.getElementById("message-input");
const sendBtn = document.getElementById("send-btn");
const composer = document.getElementById("composer");
const fileInput = document.getElementById("file-input");
const attachBtn = document.getElementById("attach-btn");
const clearBtn = document.getElementById("clear-btn");
const welcome = document.getElementById("welcome");
const uploadStatus = document.getElementById("upload-status");

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB per file
const MAX_FILES_PER_MESSAGE = 5;
const myName = (window.prompt("What should we call you?") || "Guest").trim().slice(0, 40) || "Guest";

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function fileEmoji(type, name) {
  if (type.startsWith("image/")) return "🖼️";
  if (type.startsWith("video/")) return "🎬";
  if (type.startsWith("audio/")) return "🎵";
  const ext = name.split(".").pop().toLowerCase();
  if (["pdf"].includes(ext)) return "📕";
  if (["zip", "rar", "7z", "gz"].includes(ext)) return "🗜️";
  if (["doc", "docx", "txt", "rtf"].includes(ext)) return "📄";
  if (["xls", "xlsx", "csv"].includes(ext)) return "📊";
  return "📎";
}

function makeElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderMessage(data) {
  const message = makeElement("article", "message" + (data.sender === myName ? " my-message" : ""));
  const meta = makeElement("div", "message-meta");
  meta.append(
    makeElement("span", "sender-name", data.sender || "Guest"),
    makeElement("time", "message-time", data.time || "")
  );
  message.appendChild(meta);

  if (data.content) message.appendChild(makeElement("p", "message-text", data.content));

  if (Array.isArray(data.files)) {
    data.files.forEach(file => {
      if (!file || typeof file.name !== "string" || typeof file.url !== "string") return;
      const card = makeElement("div", "file-card");
      card.appendChild(makeElement("span", "file-icon", fileEmoji(file.type || "", file.name)));
      const details = makeElement("div", "file-details");
      details.append(
        makeElement("strong", "", file.name),
        makeElement("small", "", formatBytes(file.size || 0))
      );
      const link = makeElement("a", "file-download", "↓");
      link.href = file.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.download = file.name;
      link.setAttribute("aria-label", "Download " + file.name);
      card.append(details, link);
      message.appendChild(card);

      if ((file.type || "").startsWith("image/")) {
        const image = document.createElement("img");
        image.className = "message-image";
        image.src = file.url;
        image.alt = file.name;
        image.loading = "lazy";
        message.appendChild(image);
      }
    });
  }

  chatWindow.appendChild(message);
  welcome.classList.add("hidden");
  chatWindow.scrollTop = chatWindow.scrollHeight;
}

function messagePayload(content, files) {
  return {
    sender: myName,
    content: content,
    files: files || [],
    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    createdAt: firebase.database.ServerValue.TIMESTAMP
  };
}

async function sendMessage(event) {
  event.preventDefault();
  const content = messageInput.value.trim();
  if (!content) return;
  sendBtn.disabled = true;
  try {
    await database.ref("messages").push(messagePayload(content, []));
    messageInput.value = "";
    resizeInput();
  } catch (error) {
    console.error("Message send failed:", error);
    uploadStatus.textContent = "Couldn't send your message. Check your connection and try again.";
  } finally {
    sendBtn.disabled = false;
    messageInput.focus();
  }
}

async function uploadFiles(fileList) {
  const files = Array.from(fileList);
  if (!files.length) return;
  if (files.length > MAX_FILES_PER_MESSAGE) {
    uploadStatus.textContent = "Choose up to " + MAX_FILES_PER_MESSAGE + " files at a time.";
    return;
  }
  const oversized = files.find(file => file.size > MAX_FILE_SIZE);
  if (oversized) {
    uploadStatus.textContent = oversized.name + " is larger than the 25 MB per-file limit.";
    return;
  }

  attachBtn.disabled = true;
  sendBtn.disabled = true;
  const uploaded = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      uploadStatus.textContent = "Uploading " + (i + 1) + " of " + files.length + ": " + file.name;
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const path = "chat-uploads/" + Date.now() + "_" + Math.random().toString(36).slice(2, 9) + "_" + safeName;
      const snapshot = await storage.ref(path).put(file, {
        contentType: file.type || "application/octet-stream",
        customMetadata: { uploadedBy: myName }
      });
      const url = await snapshot.ref.getDownloadURL();
      uploaded.push({ name: file.name, size: file.size, type: file.type || "", url: url, path: path });
    }
    await database.ref("messages").push(messagePayload("", uploaded));
    uploadStatus.textContent = files.length === 1 ? "File shared." : files.length + " files shared.";
  } catch (error) {
    console.error("File upload failed:", error);
    uploadStatus.textContent = "Upload failed. Make sure Firebase Storage is enabled and its rules allow this chat to upload.";
  } finally {
    attachBtn.disabled = false;
    sendBtn.disabled = false;
    fileInput.value = "";
    window.setTimeout(() => { uploadStatus.textContent = ""; }, 6000);
  }
}

function resizeInput() {
  messageInput.style.height = "auto";
  messageInput.style.height = Math.min(messageInput.scrollHeight, 105) + "px";
}

function listenForMessages() {
  database.ref("messages").limitToLast(300).on("child_added", snapshot => {
    const data = snapshot.val();
    if (data && typeof data === "object") renderMessage(data);
  }, error => {
    console.error("Message listener failed:", error);
    uploadStatus.textContent = "Couldn't load messages. Check your Firebase database rules.";
  });
}

composer.addEventListener("submit", sendMessage);
messageInput.addEventListener("input", resizeInput);
messageInput.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    composer.requestSubmit();
  }
});
attachBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => uploadFiles(fileInput.files));

clearBtn.addEventListener("click", async () => {
  const confirmed = window.confirm("Clear the conversation for everyone using this chat? This cannot be undone.");
  if (!confirmed) return;
  try {
    await database.ref("messages").remove();
    chatWindow.replaceChildren();
    welcome.classList.remove("hidden");
    uploadStatus.textContent = "Conversation cleared.";
  } catch (error) {
    console.error("Clear chat failed:", error);
    uploadStatus.textContent = "Couldn't clear the chat. Check your database permissions.";
  }
});

listenForMessages();
