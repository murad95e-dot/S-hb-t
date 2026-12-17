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
const mediaLimit = 16 * 1024 * 1024;
const io = new Server(server, { maxHttpBufferSize: mediaLimit + 1024 * 1024 });

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------------- MODELLER ----------------
const User = mongoose.model('User', new mongoose.Schema({
  email: { type: String, unique: true, required: true, lowercase: true, trim: true },
  name: String,
  color: { type: String, default: '#25D366' },
  code: String,
  codeExpires: Number,
  token: String,
  createdAt: { type: Date, default: Date.now }
}));

const Room = mongoose.model('Room', new mongoose.Schema({
  name: String,
  isGroup: { type: Boolean, default: true },
  members: [String],
  createdBy: String,
  createdAt: { type: Date, default: Date.now }
}));

const Message = mongoose.model('Message', new mongoose.Schema({
  roomId: String,
  userEmail: String,
  userName: String,
  color: String,
  type: { type: String, default: 'text' },
  content: String,
  fileName: String,
  time: { type: Date, default: Date.now }
}));

const mediaBucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'woaveMedia' });

function canAccessRoom(room, userEmail) {
  if (!room || !userEmail) return false;
  return room.name === 'Woave Community' || (Array.isArray(room.members) && room.members.includes(userEmail));
}

app.get('/api/media/:id', async (req, res) => {
  try {
    const user = await authUser(req);
    if (!user || !mongoose.isValidObjectId(req.params.id)) return res.sendStatus(404);
    const msg = await Message.findOne({ content: '/api/media/' + req.params.id });
    const room = msg && mongoose.isValidObjectId(msg.roomId) ? await Room.findById(msg.roomId) : null;
    if (!canAccessRoom(room, user.email)) return res.sendStatus(404);
    const id = new mongoose.Types.ObjectId(req.params.id);
    const bucket = mediaBucket();
    const file = await bucket.find({ _id: id }).next();
    if (!file) return res.sendStatus(404);
    const mime = (file.metadata && file.metadata.mime) || 'application/octet-stream';
    res.set({
      'Content-Type': mime,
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

function genCode() { return Math.floor(100000 + Math.random() * 900000).toString(); }
function genToken() { return crypto.randomBytes(24).toString('hex'); }

// ---------------- AUTH ----------------
async function authUser(req) {
  const token = req.headers.authorization || req.query.token;
  if (!token) return null;
  return await User.findOne({ token });
}

app.post('/api/request-code', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ error: 'Düzgün e-poçt yaz' });
    }

    const code = genCode();
    const expires = Date.now() + 10 * 60 * 1000;
    await User.findOneAndUpdate(
      { email },
      { email, code, codeExpires: expires },
      { upsert: true, new: true }
    );

    let devCode = null;
    if (transporter) {
      await transporter.sendMail({
        from: '"Woave" <' + process.env.EMAIL_USER + '>',
        to: email,
        subject: 'Woave giriş kodu',
        html: '<h2>Woave</h2><p>Giriş kodun: <b style="font-size:22px">' + code + '</b></p><p>Kod 10 dəqiqə etibarlıdır.</p>'
      });
    } else {
      devCode = code;
      console.log('\n[DEV] ' + email + ' üçün kod: ' + code + '\n');
    }
    res.json({ ok: true, devCode });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Kod göndərilə bilmədi' });
  }
});

app.post('/api/verify-code', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const code = (req.body.code || '').trim();
    const user = await User.findOne({ email });
    if (!user || !user.code) return res.status(400).json({ error: 'Kod tapılmadı' });
    if (Date.now() > (user.codeExpires || 0)) return res.status(400).json({ error: 'Kodun vaxtı bitib' });
    if (user.code !== code) return res.status(400).json({ error: 'Kod səhvdir' });

    user.token = genToken();
    user.code = null;
    if (!user.name) user.name = email.split('@')[0];
    await user.save();
    res.json({ ok: true, token: user.token, user: publicUser(user) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Xəta' });
  }
});

function publicUser(u) {
  return { email: u.email, name: u.name, color: u.color };
}

app.post('/api/profile', async (req, res) => {
  const user = await authUser(req);
  if (!user) return res.status(401).json({ error: 'Giriş lazımdır' });
  if (req.body.name) user.name = String(req.body.name).trim().slice(0, 30);
  if (req.body.color) user.color = String(req.body.color).slice(0, 20);
  await user.save();
  res.json({ ok: true, user: publicUser(user) });
});

// ---------------- ROOMS ----------------
app.get('/api/rooms', async (req, res) => {
  const user = await authUser(req);
  if (!user) return res.status(401).json({ error: 'Giriş lazımdır' });
  let rooms = await Room.find({
    $or: [{ name: 'Woave Community' }, { members: user.email }]
  });
  if (!rooms.find(r => r.name === 'Woave Community')) {
    const general = await Room.create({ name: 'Woave Community', isGroup: true, members: [] });
    rooms.unshift(general);
  }
  res.json(rooms.map(r => ({ id: r._id, name: r.name, isGroup: r.isGroup })));
});

app.post('/api/rooms', async (req, res) => {
  const user = await authUser(req);
  if (!user) return res.status(401).json({ error: 'Giriş lazımdır' });
  const name = (req.body.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: 'Ad yaz' });
  const room = await Room.create({ name, isGroup: true, members: [user.email], createdBy: user.email });
  res.json({ ok: true, room: { id: room._id, name: room.name, isGroup: true } });
});

app.post('/api/rooms/:id/join', async (req, res) => {
  const user = await authUser(req);
  if (!user) return res.status(401).json({ error: 'Giriş lazımdır' });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Yanlış otaq ID' });
  await Room.findByIdAndUpdate(req.params.id, { $addToSet: { members: user.email } });
  res.json({ ok: true });
});

// ---------------- MESAJLAR ----------------
app.get('/api/messages/:roomId', async (req, res) => {
  const user = await authUser(req);
  if (!user) return res.status(401).json({ error: 'Giriş lazımdır' });
  if (!mongoose.isValidObjectId(req.params.roomId)) return res.status(400).json({ error: 'Yanlış otaq ID' });
  const room = await Room.findById(req.params.roomId);
  if (!canAccessRoom(room, user.email)) return res.status(403).json({ error: 'Bu otağa giriş icazəniz yoxdur' });
  const msgs = await Message.find({ roomId: req.params.roomId }).sort({ time: 1 }).limit(200);
  res.json(msgs.map(m => ({
    id: m._id,
    user: m.userName,
    email: m.userEmail,
    color: m.color,
    type: m.type,
    content: m.content,
    fileName: m.fileName,
    time: m.time
  })));
});

// ---------------- SOCKET ----------------
io.use(async (socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  if (!token) return next(new Error('no auth'));
  const user = await User.findOne({ token });
  if (!user) return next(new Error('bad token'));
  socket.user = user;
  next();
});

io.on('connection', (socket) => {
  const u = socket.user;

  socket.on('joinRoom', async (roomId) => {
    if (!mongoose.isValidObjectId(roomId)) return;
    const room = await Room.findById(roomId);
    if (!room) return;
    if (room.name !== 'Woave Community' && !room.members.includes(u.email)) return;
    socket.join('room:' + roomId);
    if (room.name !== 'Woave Community') {
      await Room.findByIdAndUpdate(roomId, { $addToSet: { members: u.email } }).catch(() => {});
    }
  });

  socket.on('chat message', async (data) => {
    try {
      const { roomId, type, content, fileName } = data || {};
      if (!roomId || !content) return;
      if (typeof content !== 'string' || !mongoose.isValidObjectId(roomId)) return;
      const room = await Room.findById(roomId);
      if (!canAccessRoom(room, u.email)) return;

      const msgType = ['text', 'image', 'audio', 'video', 'file'].includes(type) ? type : 'text';
      let stored = msgType === 'text' ? content.slice(0, 10000) : content;

      if (['image', 'audio', 'video', 'file'].includes(msgType)) {
        const split = content.indexOf(',');
        if (split < 0 || !/^data:[^,]*;base64$/.test(content.slice(0, split)) || content.length > Math.ceil(mediaLimit / 3) * 4 + 1024) return;
        const bytes = Buffer.from(content.slice(split + 1), 'base64');
        if (!bytes.length || bytes.length > mediaLimit) return;
        const requested = content.slice(5, split - 7).split(';')[0];
        const mime = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|quicktime)|audio\/(webm|ogg|mp4|mpeg|wav))$/.test(requested)
          ? requested
          : 'application/octet-stream';
        const upload = mediaBucket().openUploadStream('attachment', { metadata: { mime } });
        await new Promise((ok, fail) => upload.once('finish', ok).once('error', fail).end(bytes));
        stored = '/api/media/' + upload.id;
      }

      const msg = await Message.create({
        roomId,
        userEmail: u.email,
        userName: u.name,
        color: u.color,
        type: msgType,
        content: stored,
        fileName: typeof fileName === 'string' ? fileName.slice(0, 200) : undefined
      });
      io.to('room:' + roomId).emit('chat message', {
        id: msg._id,
        roomId,
        user: u.name,
        email: u.email,
        color: u.color,
        type: msg.type,
        content: msg.content,
        fileName: msg.fileName,
        time: msg.time
      });
    } catch (e) {
      console.error('Mesaj saxlanmadı:', e.message);
    }
  });

  socket.on('call signal', async (d) => {
    try {
      if (!d || !mongoose.isValidObjectId(d.room) || !['offer', 'answer', 'ice', 'end'].includes(d.kind)) return;
      const room = await Room.findById(d.room);
      if (!canAccessRoom(room, u.email)) return;
      const signal = { room: d.room, kind: d.kind, from: socket.id, video: d.video === true, payload: d.payload };
      if (d.kind === 'offer') socket.to('room:' + d.room).emit('call signal', signal);
      else if (typeof d.to === 'string') {
        const peer = io.sockets.sockets.get(d.to);
        if (peer?.rooms.has('room:' + d.room)) peer.emit('call signal', signal);
      }
    } catch (_) {}
  });

  socket.on('typing', (roomId) => {
    if (!mongoose.isValidObjectId(roomId)) return;
    socket.to('room:' + roomId).emit('typing', { user: u.name, roomId });
  });
});

// ---------------- START ----------------
const PORT = process.env.PORT || 3000;
const MONGO = process.env.MONGODB_URI;

if (!MONGO) {
  console.log('!!! MONGODB_URI yoxdur. Zəhmət olmasa .env faylına MongoDB bağlantısını yaz.');
  process.exit(1);
}

mongoose.connect(MONGO)
  .then(() => {
    server.listen(PORT, () => console.log('Woave işləyir: http://localhost:' + PORT));
  })
  .catch(err => {
    console.error('MongoDB xətası:', err.message);
    process.exit(1);
  });
