require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 25e6 });

app.use(express.json({ limit: '30mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------------- MODELLER ----------------
const User = mongoose.model('User', new mongoose.Schema({
  email: { type: String, unique: true, required: true },
  name: String,
  color: { type: String, default: '#00a884' },
  code: String,
  codeExpires: Number,
  token: String,
  createdAt: { type: Date, default: Date.now }
}));

const Room = mongoose.model('Room', new mongoose.Schema({
  name: { type: String, required: true },
  isGroup: { type: Boolean, default: true },
  members: [String],
  createdBy: String,
  createdAt: { type: Date, default: Date.now }
}));

const Message = mongoose.model('Message', new mongoose.Schema({
  roomId: { type: String, required: true, index: true },
  userEmail: String,
  userName: String,
  color: String,
  type: { type: String, default: 'text' },
  content: String,
  fileName: String,
  time: { type: Date, default: Date.now }
}));

const mediaBucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'woaveMedia' });
const mediaLimit = 16 * 1024 * 1024;

async function authUser(req) {
  const token = req.headers.authorization || req.query.token;
  if (!token) return null;
  return await User.findOne({ token });
}

function formatMessage(msg) {
  return {
    id: String(msg._id),
    roomId: String(msg.roomId),
    user: msg.userName,
    email: msg.userEmail,
    color: msg.color,
    type: msg.type,
    content: msg.content,
    fileName: msg.fileName,
    time: msg.time
  };
}

app.get('/api/media/:id', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user || !mongoose.isValidObjectId(req.params.id)) return res.sendStatus(404);
    const msg = await Message.findOne({ content: '/api/media/' + req.params.id });
    const room = msg && mongoose.isValidObjectId(msg.roomId) && await Room.findById(msg.roomId);
    if (!room) return res.sendStatus(404);
    const id = new mongoose.Types.ObjectId(req.params.id);
    const bucket = mediaBucket();
    const file = await bucket.find({ _id: id }).next();
    if (!file) return res.sendStatus(404);
    res.set({
      'Content-Type': file.metadata?.mime || 'application/octet-stream',
      'Content-Length': String(file.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store'
    });
    bucket.openDownloadStream(id).on('error', () => res.destroy()).pipe(res);
  } catch (_) {
    if (!res.headersSent) res.sendStatus(500);
    else res.destroy();
  }
});

// ---------------- MAIL ----------------
let transporter = null;
if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
  });
}

function genCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

function genToken() {
  return crypto.randomBytes(24).toString('hex');
}

function publicUser(u) {
  return { email: u.email, name: u.name || u.email.split('@')[0], color: u.color || '#00a884' };
}

// ---------------- AUTH ----------------
app.post('/api/request-code', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ error: 'Duzgun email yaz' });
    }

    const code = genCode();
    const expires = Date.now() + 10 * 60 * 1000;
    await User.findOneAndUpdate(
      { email },
      { email, code, codeExpires: expires },
      { upsert: true, new: true }
    );

    if (transporter) {
      transporter.sendMail({
        from: '"Woave" <' + process.env.EMAIL_USER + '>',
        to: email,
        subject: 'Woave giris kodu',
        html: '<h2>Woave</h2><p>Giris kodun: <b style="font-size:22px">' + code + '</b></p><p>Kod 10 deqiqe etibarlidir.</p>'
      }).catch(() => {});
    }

    res.json({ ok: true, code, devCode: code });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Kod yaradila bilmedi' });
  }
});

app.post('/api/verify-code', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const code = (req.body.code || '').trim();
    const user = await User.findOne({ email });
    if (!user || !user.code) return res.status(400).json({ error: 'Kod tapilmadi' });
    if (Date.now() > (user.codeExpires || 0)) return res.status(400).json({ error: 'Kodun vaxti bitib' });
    if (user.code !== code) return res.status(400).json({ error: 'Kod sehvdir' });

    user.token = genToken();
    user.code = null;
    if (!user.name) user.name = email.split('@')[0];
    await user.save();
    res.json({ ok: true, token: user.token, user: publicUser(user) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Xeta' });
  }
});

app.post('/api/profile', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });
    if (typeof req.body.name === 'string' && req.body.name.trim()) {
      user.name = req.body.name.trim().slice(0, 30);
    }
    if (typeof req.body.color === 'string' && req.body.color.trim()) {
      user.color = req.body.color.trim();
    }
    await user.save();
    res.json({ ok: true, user: publicUser(user) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Profil yenilenmedi' });
  }
});

// ---------------- ROOMS ----------------
app.get('/api/rooms', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });
    let rooms = await Room.find({
      $or: [{ name: 'Woave Community' }, { isGroup: true, members: {$size: 0 } }, { members: user.email }]
    }).sort({ createdAt: -1 });

    if (!rooms.find(r => r.name === 'Woave Community')) {
      const general = await Room.create({ name: 'Woave Community', isGroup: true, members: [] });
      rooms.unshift(general);
    }
    res.json(rooms.map(r => ({ id: String(r._id), name: r.name, isGroup: r.isGroup })));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Otaqlar yuklenmedi' });
  }
});

app.post('/api/rooms', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });
    const name = (req.body.name || '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: 'Ad yaz' });

    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let room = await Room.findOne({ name: new RegExp('^' + escaped + '$', 'i') });
    if (room) {
      await Room.findByIdAndUpdate(room._id, { $addToSet: { members: user.email } });
    } else {
      room = await Room.create({ name, isGroup: true, members: [user.email], createdBy: user.email });
    }
    res.json({ ok: true, room: { id: String(room._id), name: room.name, isGroup: true } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Otaq yaradila bilmedi' });
  }
});

app.post('/api/rooms/join-by-name', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });

    const rawName = (req.body.name || '').trim().slice(0, 40);
    if (!rawName) return res.status(400).json({ error: 'Otagin adini yaz' });

    const escaped = rawName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const room = await Room.findOne({ name: new RegExp('^' + escaped + '$', 'i') });
    if (!room) return res.status(404).json({ error: 'Bu adda otaq tapilmadi' });

    await Room.findByIdAndUpdate(room._id, { $addToSet: { members: user.email } });
    res.json({ ok: true, room: { id: String(room._id), name: room.name, isGroup: room.isGroup } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Otaga girmek mumkun olmadi' });
  }
});

app.post('/api/rooms/:id/join', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Yanlis otaq' });
    await Room.findByIdAndUpdate(req.params.id, { $addToSet: { members: user.email } });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Xeta' });
  }
});

// ---------------- MESAJLAR ----------------
async function saveAndBroadcastMessage({ roomId, user, type, content, fileName }) {
  if (!roomId || !content || !mongoose.isValidObjectId(roomId)) return null;
  const room = await Room.findById(roomId);
  if (!room) return null;

  await Room.findByIdAndUpdate(room._id, { $addToSet: { members: user.email } });

  let stored = String(content).slice(0, 10000);
  if (['image', 'audio', 'video', 'file'].includes(type)) {
    const split = stored.indexOf(',');
    if (split < 0 || !/^data:[^,]*;base64$/.test(stored.slice(0, split)) || stored.length > Math.ceil(mediaLimit / 3) * 4 + 1024) {
      return null;
    }
    const bytes = Buffer.from(stored.slice(split + 1), 'base64');
    if (!bytes.length || bytes.length > mediaLimit) return null;
    const requested = stored.slice(5, split - 7).split(';')[0];
    const mime = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(webm|ogg|mp4|mpeg|wav))$/.test(requested)
      ? requested
      : 'application/octet-stream';
    const upload = mediaBucket().openUploadStream('attachment', { metadata: { mime } });
    await new Promise((ok, fail) => upload.once('finish', ok).once('error', fail).end(bytes));
    stored = '/api/media/' + upload.id;
  }

  const msg = await Message.create({
    roomId: String(room._id),
    userEmail: user.email,
    userName: user.name || user.email.split('@')[0],
    color: user.color || '#00a884',
    type: type || 'text',
    content: stored,
    fileName: typeof fileName === 'string' ? fileName.slice(0, 200) : undefined
  });

  const formatted = formatMessage(msg);
  io.to('room:' + String(room._id)).emit('chat message', formatted);
  return formatted;
}

app.get('/api/messages/:roomId', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });
    const msgs = await Message.find({ roomId: String(req.params.roomId) }).sort({ time: 1 }).limit(200);
    res.json(msgs.map(formatMessage));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Mesajlar yuklenmedi' });
  }
});

app.post('/api/messages', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user) return res.status(401).json({ error: 'Giris lazimdir' });
    const { roomId, type, content, fileName } = req.body || {};
    const saved = await saveAndBroadcastMessage({ roomId, user, type, content, fileName });
    if (!saved) return res.status(400).json({ error: 'Mesaj gonderile bilmedi' });
    res.json({ ok: true, message: saved });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Mesaj gonderile bilmedi' });
  }
});

// ---------------- SOCKET ----------------
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('no auth'));
  const user = await User.findOne({ token });
  if (!user) return next(new Error('bad token'));
  socket.user = user;
  next();
});

io.on('connection', (socket) => {
  const u = socket.user;

  socket.on('joinRoom', async (roomId) => {
    if (!roomId) return;
    socket.join('room:' + String(roomId));
    if (mongoose.isValidObjectId(roomId)) {
      await Room.findByIdAndUpdate(roomId, { $addToSet: { members: u.email } }).catch(() => {});
    }
  });

  socket.on('chat message', async (data) => {
    try {
      const { roomId, type, content, fileName } = data || {};
      if (roomId) socket.join('room:' + String(roomId));
      await saveAndBroadcastMessage({ roomId, user: u, type, content, fileName });
    } catch (e) {
      console.error('Mesaj saxlanmadi:', e.message);
    }
  });

  socket.on('typing', (roomId) => {
    if (!roomId) return;
    socket.to('room:' + String(roomId)).emit('typing', { user: u.name || u.email, roomId: String(roomId) });
  });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------------- START ----------------
const PORT = process.env.PORT || 3000;
const MONGO = process.env.MONGODB_URI;

if (!MONGO) {
  console.log('!!! MONGODB_URI yoxdur. Zehmet olmasa .env faylina MongoDB baglantisini yaz.');
  process.exit(1);
}

mongoose.connect(MONGO)
  .then(() => {
    server.listen(PORT, () => console.log('Woave isleyir: http://localhost:' + PORT));
  })
  .catch(err => {
    console.error('MongoDB xetasi:', err.message);
    process.exit(1);
  });
