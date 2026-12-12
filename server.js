const express = require('express');
const http = require('http');
const { Server } = require("socket.io");
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = 3000;

app.use(express.urlencoded({ extended: true }));
app.use(express.json()); 
app.use(express.static(path.join(__dirname, 'public')));

const usersPath = path.join(__dirname, 'users.json');
const scoresPath = path.join(__dirname, 'scores.json');
let visitors = []; 
let totalVisits = 0;
let activeGames = {}; 
let chatHistory = []; 

function sanitizeString(str) {
    return str.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function loadUsers() {
    try { return JSON.parse(fs.readFileSync(usersPath, 'utf8')); } catch (e) { return []; }
}
function saveUsers(users) { fs.writeFileSync(usersPath, JSON.stringify(users, null, 2)); }

function loadScores() {
    try { return JSON.parse(fs.readFileSync(scoresPath, 'utf8')); } catch (e) { return {}; }
}
function saveScores(scores) { fs.writeFileSync(scoresPath, JSON.stringify(scores, null, 2)); }

if (!fs.existsSync(usersPath) || loadUsers().length === 0) {
    const salt = bcrypt.genSaltSync(10);
    const hash = bcrypt.hashSync('16', salt);
    saveUsers([{ username: 'ongky', email: 'ongky@mail.com', role: 'Admin', password: hash, name: 'Ongky ST', adminUntil: null }]);
}
if (!fs.existsSync(scoresPath)) saveScores({});

// --- API USER ---
app.get('/api/users', (req, res) => { res.json(loadUsers()); });

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    const users = loadUsers();
    const user = users.find(u => u.username === username);
    
    if (user && bcrypt.compareSync(password, user.password)) {
        res.json({ success: true, user: { username: user.username, name: user.name || user.username, email: user.email, role: user.role, adminUntil: user.adminUntil } });
    } else {
        res.status(401).json({ error: "Username atau password salah!" });
    }
});

app.post('/api/register', (req, res) => {
    const { username, email, password } = req.body;
    if (!username || !email || !password) return res.status(400).json({ error: "Data tidak lengkap" });
    let users = loadUsers();
    if (users.find(u => u.username === username)) return res.status(400).json({ error: "Username sudah dipakai!" });
    
    const salt = bcrypt.genSaltSync(10);
    const hash = bcrypt.hashSync(password, salt);
    
    users.push({ username: sanitizeString(username), email: sanitizeString(email), password: hash, role: 'User', name: sanitizeString(username), adminUntil: null });
    saveUsers(users);
    
    let scores = loadScores();
    scores[username] = 0;
    saveScores(scores);
    
    res.json({ success: true });
});

// --- API UBAH ROLE (ADMIN SEMENTARA) ---
app.put('/api/users/:username/role', (req, res) => {
    const { newRole, durationMinutes } = req.body;
    let users = loadUsers();
    const index = users.findIndex(u => u.username === req.params.username);
    
    if (index !== -1) {
        users[index].role = newRole;
        
        if (newRole === 'Admin' && durationMinutes > 0) {
            const expireTime = Date.now() + (durationMinutes * 60 * 1000);
            users[index].adminUntil = expireTime;
            
            setTimeout(() => {
                let currentUsers = loadUsers();
                let uIdx = currentUsers.findIndex(u => u.username === req.params.username);
                if (uIdx !== -1 && currentUsers[uIdx].role === 'Admin') {
                    currentUsers[uIdx].role = 'User';
                    currentUsers[uIdx].adminUntil = null;
                    saveUsers(currentUsers);
                    console.log(`[AUTO] Admin sementara ${req.params.username} telah habis.`);
                }
            }, durationMinutes * 60 * 1000);
            
        } else {
            users[index].adminUntil = null;
        }
        
        saveUsers(users);
        res.json({ success: true });
    } else { res.status(404).json({ error: "User tidak ditemukan" }); }
});

app.put('/api/users/:username', (req, res) => {
    const { name, email, newPassword } = req.body;
    let users = loadUsers();
    const index = users.findIndex(u => u.username === req.params.username);
    if (index !== -1) {
        if (name) users[index].name = sanitizeString(name);
        if (email) users[index].email = sanitizeString(email);
        if (newPassword && newPassword.trim() !== "") {
            const salt = bcrypt.genSaltSync(10);
            users[index].password = bcrypt.hashSync(newPassword, salt);
        }
        saveUsers(users);
        res.json({ success: true });
    } else { res.status(404).json({ error: "User tidak ditemukan" }); }
});

app.delete('/api/users/:index', (req, res) => {
    const index = parseInt(req.params.index);
    let users = loadUsers();
    if (index >= 0 && index < users.length) {
        users.splice(index, 1);
        saveUsers(users);
        res.json({ success: true });
    } else { res.status(404).json({ error: "User tidak ditemukan" }); }
});

// --- API SCORES ---
app.get('/api/scores', (req, res) => { res.json(loadScores()); });

app.post('/api/scores/win', (req, res) => {
    const { username } = req.body;
    let scores = loadScores();
    if (scores[username] !== undefined) { scores[username] += 1; } 
    else { scores[username] = 1; }
    saveScores(scores);
    res.json({ success: true, newScore: scores[username] });
});

app.put('/api/scores/:username', (req, res) => {
    const { amount } = req.body;
    let scores = loadScores();
    if (scores[req.params.username] !== undefined) {
        scores[req.params.username] += amount;
        if(scores[req.params.username] < 0) scores[req.params.username] = 0;
        saveScores(scores);
        res.json({ success: true, newScore: scores[req.params.username] });
    } else { res.status(404).json({ error: "Skor user tidak ditemukan" }); }
});

// --- API VISITOR ---
app.post('/api/visit', (req, res) => {
    let ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    if (ip.startsWith('::ffff:')) ip = ip.substring(7);
    if (ip.length > 15) ip = ip.substring(0, 12) + '...';
    const isExist = visitors.find(v => v.ip === ip);
    if (!isExist) {
        totalVisits++;
        visitors.unshift({ ip: ip, time: new Date().toLocaleTimeString('id-ID') });
        if (visitors.length > 10) visitors.pop();
    }
    res.json({ total: totalVisits, visitors: visitors });
});

// --- SOCKET.IO GAME & CHAT ---
io.on('connection', (socket) => {
    socket.emit('chatHistory', chatHistory);

    socket.on('sendMessage', (data) => {
        const cleanMessage = sanitizeString(data.message);
        chatHistory.push({ username: data.username, message: cleanMessage });
        if(chatHistory.length > 50) chatHistory.shift(); 
        io.emit('newMessage', { username: data.username, message: cleanMessage });
    });

    socket.on('createRoom', () => {
        const roomCode = Math.random().toString(36).substring(2, 6).toUpperCase();
        activeGames[roomCode] = { board: ['', '', '', '', '', '', '', '', ''], playerX: socket.id, playerO: null, turn: 'X', status: 'waiting' };
        socket.join(roomCode);
        socket.emit('roomCreated', roomCode);
    });
    socket.on('joinRoom', (roomCode) => {
        const game = activeGames[roomCode];
        if (!game) return socket.emit('errorMsg', 'Room tidak ditemukan');
        if (game.playerO) return socket.emit('errorMsg', 'Room sudah penuh');
        game.playerO = socket.id; game.status = 'playing';
        socket.join(roomCode);
        io.to(roomCode).emit('gameStarted', game);
    });
    socket.on('makeMove', ({ roomCode, index }) => {
        const game = activeGames[roomCode];
        if (!game) return;
        const player = socket.id === game.playerX ? 'X' : (socket.id === game.playerO ? 'O' : null);
        if (game.status === 'playing' && game.turn === player && game.board[index] === '') {
            game.board[index] = player;
            game.turn = player === 'X' ? 'O' : 'X';
            io.to(roomCode).emit('boardUpdated', game);
        }
    });
});

app.use((req, res) => { res.sendFile(path.join(__dirname, 'public', 'index.html')); });

server.listen(PORT, () => { console.log(`Server jalan di http://localhost:${PORT}`); });
