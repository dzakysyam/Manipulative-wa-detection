process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);

    if (String(reason).toLowerCase().includes('auth timeout')) {
        console.log('Auth timeout terdeteksi, tetapi bot tidak dimatikan otomatis.');
        return;
    }
});

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error.message);
});

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const axios = require('axios');
const path = require('path');
require('dotenv').config();

const API_URL = process.env.FASTAPI_URL || 'http://127.0.0.1:8000/predict';
const ADMIN_NUMBER = process.env.ADMIN_NUMBER || '6285691597400@c.us';
const SESSION_PATH = path.join(__dirname, 'sessions');

let botReady = false;

const client = new Client({
    authStrategy: new LocalAuth({
        clientId: 'manipulative-wa-bot',
        dataPath: SESSION_PATH
    }),
    authTimeoutMs: 120000,
    qrMaxRetries: 5,
    restartOnAuthFail: true,
    puppeteer: {
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--no-first-run',
            '--no-zygote'
        ]
    }
});

client.on('qr', (qr) => {
    console.log('Scan QR Code berikut:');
    qrcode.generate(qr, { small: true });
});

client.on('loading_screen', (percent, message) => {
    console.log(`Loading WhatsApp: ${percent}% - ${message}`);
});

client.on('change_state', (state) => {
    console.log('State berubah:', state);
});

client.on('authenticated', () => {
    console.log('Session authenticated');
});

client.on('auth_failure', (message) => {
    console.error('Auth failed:', message);
});

client.on('ready', () => {
    botReady = true;
    console.log('Bot siap digunakan');
    console.log('Session:', SESSION_PATH);
    console.log('Gunakan !cek <pesan> untuk deteksi');
});

client.on('disconnected', (reason) => {
    botReady = false;
    console.log('Disconnected:', reason);
});

function formatConfidence(confidence) {
    const value = Number(confidence);

    if (!Number.isFinite(value)) {
        return 'N/A';
    }

    return value.toFixed(2) + '%';
}

function getRiskLevel(confidence, prediction) {
    const value = Number(confidence);

    if (prediction !== 'manipulative') {
        return 'Rendah';
    }

    if (!Number.isFinite(value)) {
        return 'Unknown';
    }

    if (value >= 80) {
        return 'Tinggi';
    }

    if (value >= 50) {
        return 'Sedang';
    }

    return 'Rendah';
}

function getDetectionReason(originalText, prediction, cleanedMessage = '') {
    if (prediction !== 'manipulative') {
        return '- Pesan tidak menunjukkan pola manipulatif yang kuat berdasarkan hasil deteksi model.';
    }

    const text = `${originalText} ${cleanedMessage}`.toLowerCase();
    const reasons = [];

    if (/bank|rekening|mobile banking|m-banking|mbanking|pin|otp|login|verifikasi|diblokir|keblokir/.test(text)) {
        reasons.push('- Terdapat konteks perbankan, verifikasi akun, atau akses layanan keuangan.');
    }

    if (/transfer|talangin|pinjam|bayar|uang|saldo|virtual account|va|rekening|rupiah|rp|nominal_uang/.test(text)) {
        reasons.push('- Terdapat unsur permintaan uang, transfer, atau pembayaran.');
    }

    if (/segera|sekarang|cepat|darurat|mendesak|hari ini|malam|menit|dibekukan|blokir/.test(text)) {
        reasons.push('- Terdapat tekanan waktu atau urgensi yang mendorong penerima bertindak cepat.');
    }

    if (/admin|pihak bank|customer service|cs|hrd|hr|kurir|perusahaan|resmi|kantor|tim verifikasi/.test(text)) {
        reasons.push('- Terdapat pola penyamaran sebagai pihak resmi atau otoritas tertentu.');
    }

    if (/link|tautan|url|http|www|formulir|telegram|klik|login/.test(text)) {
        reasons.push('- Terdapat arahan untuk membuka tautan atau mengikuti instruksi tertentu.');
    }

    if (/tolong|maaf|ganggu|ibu|ayah|orang tua|rumah sakit|rs|obat|panik|kecelakaan|keluarga/.test(text)) {
        reasons.push('- Terdapat tekanan emosional yang dapat memengaruhi keputusan penerima.');
    }

    if (/otp|password|pin|kode verifikasi|nik|ktp|data pribadi|nomor kartu/.test(text)) {
        reasons.push('- Terdapat indikasi permintaan data sensitif atau informasi pribadi.');
    }

    if (/hadiah|bonus|komisi|cashback|undian|menang|klaim|reward/.test(text)) {
        reasons.push('- Terdapat iming-iming keuntungan atau hadiah yang berpotensi menyesatkan.');
    }

    if (reasons.length === 0) {
        reasons.push('- Pesan terdeteksi manipulatif berdasarkan pola bahasa yang dipelajari oleh model machine learning.');
    }

    return reasons.join('\n');
}

function getActionSuggestion(prediction, confidence) {
    const value = Number(confidence);

    if (prediction !== 'manipulative') {
        return 'Pesan terlihat aman berdasarkan hasil deteksi sistem. Namun, tetap lakukan verifikasi jika pesan meminta data pribadi, uang, OTP, atau tindakan yang tidak biasa.';
    }

    if (Number.isFinite(value) && value >= 80) {
        return 'Disarankan untuk tidak langsung membalas atau mengikuti instruksi pesan ini.\n' +
            '- Jangan mengirim uang sebelum melakukan verifikasi.\n' +
            '- Jangan memberikan OTP, PIN, password, atau data pribadi.\n' +
            '- Hubungi pihak terkait melalui nomor resmi.\n' +
            '- Abaikan tautan yang terlihat mencurigakan.';
    }

    if (Number.isFinite(value) && value >= 50) {
        return 'Disarankan untuk berhati-hati sebelum merespons pesan ini.\n' +
            '- Verifikasi identitas pengirim melalui jalur lain.\n' +
            '- Jangan langsung percaya pada permintaan mendadak.\n' +
            '- Periksa kembali nomor rekening, tautan, atau instruksi yang diberikan.';
    }

    return 'Pesan memiliki beberapa indikasi risiko. Lakukan verifikasi terlebih dahulu sebelum membalas, mengirim data, atau mengikuti instruksi dalam pesan.';
}

function buildUserReply(result, messageToCheck) {
    const prediction = result.prediction;
    const confidence = result.confidence;
    const riskLevel = getRiskLevel(confidence, prediction);
    const reason = getDetectionReason(messageToCheck, prediction, result.cleaned_message || '');
    const suggestion = getActionSuggestion(prediction, confidence);

    let replyText = '';

    if (prediction === 'manipulative') {
        replyText += 'HASIL DETEKSI: PESAN MANIPULATIF\n';
        replyText += '========================\n\n';
    } else {
        replyText += 'HASIL DETEKSI: AMAN\n';
        replyText += '========================\n\n';
    }

    replyText += 'Status: ' + (prediction === 'manipulative' ? 'MANIPULATIF' : 'Non-Manipulatif') + '\n';
    replyText += 'Confidence: ' + formatConfidence(confidence) + '\n';
    replyText += 'Risk Level: ' + riskLevel + '\n';
    replyText += 'Model: ' + (result.model_used || 'SVM') + '\n\n';
    replyText += 'Alasan Deteksi:\n' + reason + '\n\n';
    replyText += 'Saran Tindakan:\n' + suggestion + '\n\n';
    replyText += '========================\n';
    replyText += 'Pesan yang dicek:\n"' + messageToCheck + '"';

    return replyText;
}

function buildAdminAlert(result, messageToCheck, message) {
    const prediction = result.prediction;
    const confidence = result.confidence;
    const riskLevel = getRiskLevel(confidence, prediction);
    const reason = getDetectionReason(messageToCheck, prediction, result.cleaned_message || '');

    return 'PERINGATAN: PESAN MANIPULATIF TERDETEKSI\n\n' +
        'Status: MANIPULATIF\n' +
        'Confidence: ' + formatConfidence(confidence) + '\n' +
        'Risk Level: ' + riskLevel + '\n' +
        'Model: ' + (result.model_used || 'SVM') + '\n\n' +
        'Dari: ' + (message.author || message.from) + '\n' +
        'Chat ID: ' + message.from + '\n' +
        'Waktu: ' + new Date().toLocaleString('id-ID') + '\n\n' +
        'Alasan Deteksi:\n' + reason + '\n\n' +
        'Isi Pesan:\n' + messageToCheck;
}

client.on('message', async (message) => {
    try {
        if (!botReady) {
            console.log('Pesan masuk, tetapi bot belum ready.');
            return;
        }

        if (message.fromMe) {
            return;
        }

        const text = (message.body || '').trim();

        console.log('Pesan masuk:', {
            from: message.from,
            author: message.author,
            fromMe: message.fromMe,
            body: text
        });

        if (!text) {
            return;
        }

        if (text.toLowerCase() === '!id') {
            await message.reply('Chat ID: ' + message.from);
            return;
        }

        if (!text.toLowerCase().startsWith('!cek ')) {
            return;
        }

        const messageToCheck = text.replace(/^!cek\s+/i, '').trim();

        if (!messageToCheck) {
            await message.reply('Format salah.\nGunakan: !cek <pesan>\nContoh: !cek Mobile banking saya keblokir, tolong transfer sekarang.');
            return;
        }

        await message.reply('Menganalisis pesan...');

        const response = await axios.post(
            API_URL,
            {
                message: messageToCheck,
                sender_id: message.author || message.from,
                chat_id: message.from
            },
            {
                timeout: 15000
            }
        );

        const result = response.data;
        const replyText = buildUserReply(result, messageToCheck);

        await message.reply(replyText);

        if (result.prediction === 'manipulative') {
            const adminAlert = buildAdminAlert(result, messageToCheck, message);

            try {
                await client.sendMessage(ADMIN_NUMBER, adminAlert);
                console.log('Notifikasi admin terkirim:', ADMIN_NUMBER);
            } catch (adminError) {
                console.error('Gagal mengirim notifikasi admin:', adminError.message);
            }

            console.log('Pesan manipulatif terdeteksi dari ' + message.from);
        }

    } catch (error) {
        console.error('Error:', error.response?.data || error.message);

        let errorMessage = 'Terjadi kesalahan saat memproses deteksi.\n';

        if (error.code === 'ECONNREFUSED') {
            errorMessage += 'FastAPI belum berjalan.\n';
            errorMessage += 'Jalankan backend dengan perintah:\n';
            errorMessage += 'python -m uvicorn app:app --reload --host 127.0.0.1 --port 8000';
        } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
            errorMessage += 'Request ke FastAPI timeout. Coba ulangi beberapa saat lagi.';
        } else {
            errorMessage += 'Periksa terminal bot dan backend untuk melihat detail error.';
        }

        try {
            await message.reply(errorMessage);
        } catch (replyError) {
            console.error('Gagal mengirim pesan error:', replyError.message);
        }
    }
});

console.log('Memulai WhatsApp Bot...');
console.log('API:', API_URL);
console.log('Admin:', ADMIN_NUMBER);
console.log('Session path:', SESSION_PATH);

client.initialize().catch((error) => {
    console.error('Gagal menjalankan WhatsApp client:', error);
});