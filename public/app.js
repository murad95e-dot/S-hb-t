// ===== STATE =====
let token = localStorage.getItem('woave_token');
let me = JSON.parse(localStorage.getItem('woave_me') || 'null');
let darkMode = localStorage.getItem('woave_dark') === '1';
let socket = null;
let currentRoom = null;
let rooms = [];
let pendingEmail = '';
let recorder = null, recChunks = [], recStart = 0, recTimer = null;

const $ = id => document.getElementById(id);

// ===== API =====
async function api(path, method='GET', body=null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (token) opts.headers['Authorization'] = token;
  if (body) opts.body = JSON.stringify(body);
  const r = await fetch('/api' + path, opts);
  const d = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(d.error || 'Xeta');
  return d;
}

// ===== DARK =====
function applyDark(){
  document.body.classList.toggle('dark', darkMode);
  $('darkToggle').checked = darkMode;
  localStorage.setItem('woave_dark', darkMode?'1':'0');
  document.querySelector('meta[name=theme-color]').setAttribute('content', darkMode?'#111B21':'#075E54');
}

// ===== LOGIN =====
function showLogin(){
  $('loginScreen').style.display='flex';
  $('mainApp').style.display='none';
  $('step1').style.display='block';
  $('step2').style.display='none';
}

$('sendCodeBtn').onclick = async () => {
  const email = $('emailInput').value.trim();
  $('loginErr').textContent='';
  $('devCodeHint').textContent='';
  if (!email) { $('loginErr').textContent='Email yaz'; return; }
  try {
    $('sendCodeBtn').textContent='Göndərilir...';
    const d = await api('/request-code', 'POST', { email });
    pendingEmail = email;
    $('step1').style.display='none';
    $('step2').style.display='block';
    $('codeInput').focus();
    if (d.devCode) $('devCodeHint').textContent = 'TEST KODU: ' + d.devCode + ' (email qurulmayıb)';
    // Not: devCode step2-de gorunmesi ucun ora kocur
    if (d.devCode) { $('codeInput').value = d.devCode; }
  } catch(e) {
    $('loginErr').textContent = e.message;
  } finally {
    $('sendCodeBtn').textContent='Kod göndər';
  }
};

$('backLogin').onclick = () => { $('step1').style.display='block'; $('step2').style.display='none'; };

$('verifyBtn').onclick = async () => {
  const code = $('codeInput').value.trim();
  $('loginErr').textContent='';
  if (!code) { $('loginErr').textContent='Kodu yaz'; return; }
  try {
    $('verifyBtn').textContent='Yoxlanılır...';
    const d = await api('/verify-code', 'POST', { email: pendingEmail, code });
    token = d.token; me = d.user;
    localStorage.setItem('woave_token', token);
    localStorage.setItem('woave_me', JSON.stringify(me));
    enterApp();
  } catch(e) {
    $('loginErr').textContent = e.message;
  } finally {
    $('verifyBtn').textContent='Təsdiqlə';
  }
};

// ===== ENTER APP =====
function enterApp(){
  $('loginScreen').style.display='none';
  $('mainApp').style.display='flex';
  renderProfile();
  connectSocket();
  loadRooms();
}

function renderProfile(){
  $('setName').textContent = me.name;
  $('setEmail').textContent = me.email;
  const a = $('setAvatar');
  a.textContent = me.name.charAt(0).toUpperCase();
  a.style.background = me.color || '#25D366';
}

async function loadRooms(){
  try {
    rooms = await api('/rooms');
    renderRooms();
  } catch(e){ console.error(e); }
}

function renderRooms(){
  const list = $('roomList');
  list.innerHTML='';
  rooms.forEach(r => {
    const div = document.createElement('div');
    div.className='room-item';
    div.innerHTML = `<div class="avatar">${r.name.charAt(0).toUpperCase()}</div>
      <div><div class="ri-name">${esc(r.name)}</div>
      <div class="ri-sub">${r.isGroup?'qrup':'şəxsi'}</div></div>`;
    div.onclick = () => openRoom(r);
    list.appendChild(div);
  });
}

// ===== TABS =====
document.querySelectorAll('.nav-btn').forEach(b => b.onclick = () => {
  document.querySelectorAll('.nav-btn').forEach(x=>x.classList.remove('active'));
  document.querySelectorAll('.tab-page').forEach(x=>x.classList.remove('active'));
  b.classList.add('active');
  $('tab-'+b.dataset.tab).classList.add('active');
});

$('darkToggle').onchange = e => { darkMode = e.target.checked; applyDark(); };
$('logoutBtn').onclick = () => {
  localStorage.removeItem('woave_token'); localStorage.removeItem('woave_me');
  token=null; me=null; if(socket) socket.disconnect(); showLogin();
};

// ===== YENI QRUP =====
$('addGroupBtn').onclick = () => { $('groupModal').style.display='flex'; $('groupName').focus(); };
$('groupCancel').onclick = () => { $('groupModal').style.display='none'; };
$('groupCreate').onclick = async () => {
  const name = $('groupName').value.trim();
  if (!name) return;
  try {
    const d = await api('/rooms','POST',{ name });
    rooms.push(d.room);
    renderRooms();
    $('groupModal').style.display='none'; $('groupName').value='';
  } catch(e){ alert(e.message); }
};

// ===== CHAT =====
function openRoom(r){
  currentRoom = r;
  $('chatView').style.display='flex';
  $('chatName').textContent = r.name;
  $('chatStatus').textContent = 'onlayn';
  $('chatAvatar').textContent = r.name.charAt(0).toUpperCase();
  if (socket) socket.emit('joinRoom', r.id);
  loadMessages(r.id);
}
$('backBtn').onclick = () => { $('chatView').style.display='none'; currentRoom=null; };

async function loadMessages(roomId){
  const area = $('chatArea');
  area.innerHTML='';
  try {
    const msgs = await api('/messages/'+roomId);
    if (!msgs.length) area.innerHTML='<div style="text-align:center;color:#888;font-size:13px;padding:20px">Hələ mesaj yoxdur</div>';
    msgs.forEach(m => renderMsg(m));
    area.scrollTop = area.scrollHeight;
  } catch(e){ console.error(e); }
}

function renderMsg(m){
  const area = $('chatArea');
  const mine = m.email === me.email;
  const div = document.createElement('div');
  div.className = 'msg ' + (mine?'out':'in');
  if (!mine) { const n=document.createElement('span'); n.className='name'; n.textContent=m.user; div.append(n); }
  if (['image','audio','video','file'].includes(m.type)) {
    const node=document.createElement(({image:'img',audio:'audio',video:'video',file:'a'})[m.type]);
    if(m.type==='file'){node.textContent=m.fileName||'Fayl';node.download=m.fileName||'fayl';node.className='file-link';}
    else {node.controls=true;node.playsInline=true;}
    const set=url=>{if(m.type==='file')node.href=url;else node.src=url;};
    if(/^\/api\/media\/[0-9a-f]{24}$/.test(m.content)) fetch(m.content,{headers:{Authorization:token}}).then(r=>{if(!r.ok)throw Error();return r.blob();}).then(b=>set(URL.createObjectURL(b))).catch(()=>{node.replaceWith(document.createTextNode('Fayl açıla bilmədi'));});
    else if(/^data:[^,]*;base64,[A-Za-z0-9+/=]+$/.test(m.content))set(m.content);
    div.append(node);
  } else div.append(document.createTextNode(m.content));
  const meta=document.createElement('div');meta.className='meta';meta.textContent=fmtTime(m.time);div.append(meta);
  area.appendChild(div);
  area.scrollTop = area.scrollHeight;
}

function send(){
  const input = $('msgInput');
  const text = input.value.trim();
  if (!text || !currentRoom) return;
  socket.emit('chat message', { roomId: currentRoom.id, type:'text', content:text });
  input.value='';
  updateSendBtn();
}

$('sendBtn').onclick = send;
$('msgInput').addEventListener('keydown', e => { if(e.key==='Enter') send(); });

// ===== EMOJI =====
const EMOJIS = ['😀','😃','😄','😁','😆','😅','😂','🤣','😊','😇','🙂','😉','😍','🥰','😘','😗','😙','😚','🙃','😋','😛','😝','😜','🤪','🤨','🧐','🤓','😎','🥳','😏','💬','❤️','🧡','💛','💚','💙','💜','🖤','👍','👎','👏','🙏','💪','🔥','✨','🎉','😢','😭','😡','🤔','👌','✌️','🤝','💯','😂','🥺','😴'];
const ep = $('emojiPanel');
EMOJIS.forEach(e => { const s=document.createElement('span'); s.textContent=e; s.onclick=()=>{ $('msgInput').value += e; }; ep.appendChild(s); });
$('emojiBtn').onclick = () => ep.classList.toggle('open');

// ===== FAYL / ŞƏKİL =====
$('attachBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = e => {
  const file = e.target.files[0];
  if (!file || !currentRoom) return;
  if (file.size > 16*1024*1024) { alert('Fayl 16 MB-dan böyükdür'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const type = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'file';
    socket.emit('chat message', {
      roomId: currentRoom.id, type, content: reader.result, fileName: file.name
    });
  };
  reader.readAsDataURL(file);
  e.target.value='';
};

// ===== SƏSLİ MESAJ =====
function updateSendBtn(){
  const has = $('msgInput').value.trim().length > 0;
  $('sendBtn').style.display = has ? 'block' : 'none';
  $('micBtn').style.display = has ? 'none' : 'block';
}
$('msgInput').addEventListener('input', updateSendBtn);
updateSendBtn();

$('micBtn').onclick = async () => {
  if (!currentRoom) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio:true });
    recorder = new MediaRecorder(stream);
    recChunks = [];
    recorder.ondataavailable = e => recChunks.push(e.data);
    recorder.onstop = () => { stream.getTracks().forEach(t=>t.stop()); };
    recorder.start();
    recStart = Date.now();
    $('recordingBar').style.display='flex';
    $('micBtn').style.display='none';
    recTimer = setInterval(()=>{
      const s = Math.floor((Date.now()-recStart)/1000);
      $('recTime').textContent = Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
    },500);
  } catch(e){ alert('Mikrofona icazə lazımdır'); }
};

$('cancelRec').onclick = () => {
  if(recorder){ recorder.stop(); recorder=null; }
  clearInterval(recTimer);
  recChunks=[];
  $('recordingBar').style.display='none';
  updateSendBtn();
};

$('sendRec').onclick = () => {
  if(!recorder) return;
  recorder.onstop = () => {
    const blob = new Blob(recChunks, { type:'audio/webm' });
    const reader = new FileReader();
    reader.onload = () => {
      socket.emit('chat message', { roomId: currentRoom.id, type:'audio', content: reader.result });
    };
    reader.readAsDataURL(blob);
  };
  recorder.stop();
  clearInterval(recTimer);
  $('recordingBar').style.display='none';
  recorder=null;
  updateSendBtn();
};

// ===== SOCKET =====
function connectSocket(){
  socket = io({ auth: { token } });
  socket.on('call signal', d => window.handleCall?.(d));
  socket.on('disconnect', () => window.stopCall?.(false));
  socket.on('connect', () => {
    if (currentRoom) socket.emit('joinRoom', currentRoom.id);
  });
  socket.on('chat message', m => {
    if (currentRoom && m.roomId === currentRoom.id) renderMsg(m);
  });
  socket.on('typing', d => {
    if (currentRoom && d.roomId===currentRoom.id) {
      $('chatStatus').textContent = d.user + ' yazır...';
      setTimeout(()=>{ $('chatStatus').textContent='onlayn'; }, 1500);
    }
  });
}

// ===== HELPERS =====
function esc(t){ return String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function fmtTime(ts){ const d=new Date(ts); return d.getHours().toString().padStart(2,'0')+':'+d.getMinutes().toString().padStart(2,'0'); }

// ===== INIT =====
applyDark();
if (token && me) enterApp(); else showLogin();
