const { kv } = require('@vercel/kv');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const bcrypt = require('bcryptjs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- ROUTING BIAR HALAMAN DEPAN KEBUKA ---
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

let visitors = [];
let totalVisits = 0;
let chatHistory = [];

function sanitizeString(str) {
    if (!str) return "";
    return str.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ==========================================
// DATABASE FUNCTIONS (VERCEL KV)
// ==========================================

async function loadUsers() {
    try {
        const keys = await kv.keys('user:*');
        if (!keys || keys.length === 0) return [];
        const users = await Promise.all(keys.map(k => kv.get(k)));
        return users;
    } catch (e) {
        console.error("KV Error loadUsers:", e);
        return [];
    }
}

async function saveUser(user) {
    try {
        await kv.set(`user:${user.username}`, user);
    } catch (e) {
        console.error("KV Error saveUser:", e);
    }
}

async function deleteUser(username) {
    try {
        await kv.del(`user:${username}`);
    } catch (e) {
        console.error("KV Error deleteUser:", e);
    }
}

async function loadScores() {
    try {
        const keys = await kv.keys('score:*');
        if (!keys || keys.length === 0) return {};
        const scores = await Promise.all(keys.map(k => kv.get(k)));
        let scoreObj = {};
        keys.forEach((k, i) => {
            scoreObj[k.replace('score:', '')] = scores[i];
        });
        return scoreObj;
    } catch (e) {
        return {};
    }
}

async function saveScore(username, score) {
    try {
        await kv.set(`score:${username}`, score);
    } catch (e) {
        console.error("KV Error saveScore:", e);
    }
}

// ==========================================
// INIT DEFAULT ADMIN (JALAN SAAT START)
// ==========================================
(async () => {
    const currentUsers = await loadUsers();
    if (currentUsers.length === 0) {
        const salt = bcrypt.genSaltSync(10);
        const hash = bcrypt.hashSync('ongky123', salt);
        const defaultAdmin = { 
            username: 'ongky', 
            email: 'ongky@mail.com', 
            role: 'Admin', 
            password: hash, 
            name: 'Ongky' 
        };
        await saveUser(defaultAdmin);
        console.log("Admin default berhasil dibuat di Database!");
    }
})();

// ==========================================
// API ROUTES
// ==========================================

// 1. VISITORS
app.get('/api/visitors', (req, res) => {
    res.json({ visitors, totalVisits });
});

// 2. USERS
app.get('/api/users', async (req, res) => {
    const users = await loadUsers();
    res.json(users.map(u => ({ username: u.username, role: u.role, name: u.name, email: u.email })));
});

app.get('/api/users/:username', async (req, res) => {
    const users = await loadUsers();
    const user = users.find(u => u.username === req.params.username);
    if (user) res.json(user);
    else res.status(404).json({ error: "User tidak ditemukan" });
});

app.post('/api/register', async (req, res) => {
    try {
        const { username, email, password, name } = req.body;
        const users = await loadUsers();
        if (users.find(u => u.username === username)) {
            return res.status(400).json({ error: "Username sudah dipakai" });
        }
        const salt = bcrypt.genSaltSync(10);
        const hash = bcrypt.hashSync(password, salt);
        const newUser = { 
            username: sanitizeString(username), 
            email: sanitizeString(email), 
            role: 'User', 
            password: hash, 
            name: sanitizeString(name) || username 
        };
        await saveUser(newUser);
        res.json({ message: "Registrasi berhasil", user: newUser });
    } catch (e) {
        res.status(500).json({ error: "Gagal register" });
    }
});

app.put('/api/users/:username', async (req, res) => {
    try {
        const { name, email, newPassword, role } = req.body;
        const users = await loadUsers();
        const userIndex = users.findIndex(u => u.username === req.params.username);
        
        if (userIndex === -1) return res.status(404).json({ error: "User tidak ditemukan" });
        
        let updatedUser = { ...users[userIndex] };
        if (name) updatedUser.name = sanitizeString(name);
        if (email) updatedUser.email = sanitizeString(email);
        if (role) updatedUser.role = sanitizeString(role);
        if (newPassword) {
            const salt = bcrypt.genSaltSync(10);
            updatedUser.password = bcrypt.hashSync(newPassword, salt);
        }
        
        await saveUser(updatedUser);
        res.json({ message: "User berhasil diupdate", user: updatedUser });
    } catch (e) {
        res.status(500).json({ error: "Gagal update user" });
    }
});

// 3. LEADERBOARD
app.get('/api/leaderboard', async (req, res) => {
    const scores = await loadScores();
    const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 10);
    res.json(sorted);
});

// 4. CHAT HISTORY
app.get('/api/chat', (req, res) => {
    res.json(chatHistory);
});

// ==========================================
// SOCKET.IO (CHAT & GAME REALTIME)
// ==========================================
io.on('connection', (socket) => {
    totalVisits++;
    visitors.unshift({ ip: socket.handshake.address, time: new Date().toLocaleTimeString() });
    if (visitors.length > 10) visitors.pop();
    io.emit('visitorUpdate', { visitors, totalVisits });

    socket.on('chatMessage', (msg) => {
        const safeMsg = {
            user: sanitizeString(msg.user),
            text: sanitizeString(msg.text),
            time: new Date().toLocaleTimeString()
        };
        chatHistory.push(safeMsg);
        if (chatHistory.length > 50) chatHistory.shift();
        io.emit('chatMessage', safeMsg);
    });

    socket.on('gameWin', async (username) => {
        if (!username) return;
        let scores = await loadScores();
        let currentScore = scores[username] || 0;
        await saveScore(username, currentScore + 1);
        io.emit('leaderboardUpdate', Object.entries(await loadScores()).sort((a, b) => b[1] - a[1]).slice(0, 10));
    });
});

// START SERVER
server.listen(PORT, () => {
    console.log(`Server berjalan di port ${PORT}`);
});
module.exports = app;
