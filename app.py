import re
import json
import joblib
import numpy as np
import os
import mysql.connector
from dotenv import load_dotenv
from pathlib import Path
from typing import Optional
from fastapi import FastAPI
from pydantic import BaseModel


BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

app = FastAPI(title="Manipulative Message Detection API")

MODEL_PATH = BASE_DIR / "ModelPesanManipulative.joblib"
METADATA_PATH = BASE_DIR / "model_metadata.json"

model = joblib.load(MODEL_PATH)

MODEL_USED = "SVM"

if METADATA_PATH.exists():
    with open(METADATA_PATH, "r", encoding="utf-8") as f:
        metadata = json.load(f)
        MODEL_USED = metadata.get("best_model_name", "SVM")


class MessageInput(BaseModel):
    message: str
    sender_id: Optional[str] = None
    chat_id: Optional[str] = None


def clean_text(text):
    text = str(text).lower()

    # Normalisasi bahasa chat
    text = re.sub(r"\bgua\b|\bgue\b|\bgw\b", " saya ", text)
    text = re.sub(r"\bnyokap\b|\bnyokapku\b", " ibu ", text)
    text = re.sub(r"\bbokap\b|\bbokapku\b", " ayah ", text)
    text = re.sub(r"\brs\b|\brumkit\b", " rumah sakit ", text)
    text = re.sub(r"\bm[\s\-]?banking\b|\bmbanking\b", " mobile banking ", text)
    text = re.sub(r"\bva\b", " virtual account ", text)
    text = re.sub(r"\brp\b", " rupiah ", text)

    # Token penting
    text = re.sub(r"http\S+|www\S+", " url ", text)
    text = re.sub(r"\b\d{1,3}([.,]\d{3})+\b", " nominal_uang ", text)
    text = re.sub(r"\b\d{4,}\b", " nomor ", text)
    text = re.sub(r"\d+", " angka ", text)

    # Bersihkan karakter, underscore tetap dipertahankan
    text = re.sub(r"[^a-zA-Z_\s]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()

    # Token risiko social engineering
    risk_tokens = []

    bank_terms = [
        "bank", "rekening", "mobile banking", "pin", "otp",
        "login", "diblokir", "keblokir", "verifikasi"
    ]

    money_terms = [
        "transfer", "talangin", "bayar", "rupiah", "nominal_uang",
        "virtual account", "rekening", "uang", "komisi", "saldo",
        "ganti", "balikin"
    ]

    urgency_terms = [
        "sekarang", "segera", "cepat", "darurat", "malam malam",
        "panik", "menit", "hari ini", "dibekukan"
    ]

    authority_terms = [
        "admin", "bank", "hr", "kurir", "perusahaan", "resmi",
        "nasabah", "pihak", "tim", "kantor"
    ]

    link_terms = [
        "url", "link", "tautan", "telegram", "formulir"
    ]

    emotion_terms = [
        "ibu", "ayah", "obat", "rumah sakit", "tolong",
        "maaf", "ganggu", "panik"
    ]

    if any(term in text for term in bank_terms):
        risk_tokens.append("risk_bank")

    if any(term in text for term in money_terms):
        risk_tokens.append("risk_money")

    if any(term in text for term in urgency_terms):
        risk_tokens.append("risk_urgency")

    if any(term in text for term in authority_terms):
        risk_tokens.append("risk_authority")

    if any(term in text for term in link_terms):
        risk_tokens.append("risk_link")

    if any(term in text for term in emotion_terms):
        risk_tokens.append("risk_emotion")

    if risk_tokens:
        text = text + " " + " ".join(risk_tokens)

    text = re.sub(r"\s+", " ", text).strip()
    return text


def map_prediction(pred):
    if isinstance(pred, str):
        return pred

    pred = int(pred)

    label_map = {
        0: "non_manipulative",
        1: "manipulative"
    }

    return label_map.get(pred, str(pred))


def get_db_connection():
    return mysql.connector.connect(
        host=os.getenv("DB_HOST", "localhost"),
        user=os.getenv("DB_USER", "root"),
        password=os.getenv("DB_PASSWORD", ""),
        database=os.getenv("DB_NAME", "manipulative_wa_db"),
        port=int(os.getenv("DB_PORT", 3306))
    )


def save_detection_log(
    sender_id,
    chat_id,
    message_text,
    cleaned_text,
    prediction,
    confidence,
    model_used
):
    conn = None
    cursor = None

    try:
        conn = get_db_connection()
        cursor = conn.cursor()

        query = """
        INSERT INTO detection_logs
        (sender_id, chat_id, message_text, cleaned_text, prediction, confidence, model_used)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """

        values = (
            sender_id,
            chat_id,
            message_text,
            cleaned_text,
            prediction,
            confidence,
            model_used
        )

        cursor.execute(query, values)
        conn.commit()

        return True

    except Exception as e:
        print("Gagal menyimpan log ke MySQL:", e)
        return False

    finally:
        if cursor is not None:
            cursor.close()

        if conn is not None and conn.is_connected():
            conn.close()


@app.get("/")
def home():
    return {
        "status": "active",
        "message": "API deteksi pesan manipulatif aktif",
        "model_used": MODEL_USED
    }


@app.get("/db-test")
def db_test():
    conn = None
    cursor = None

    try:
        conn = get_db_connection()
        cursor = conn.cursor()

        cursor.execute("SELECT DATABASE();")
        database_name = cursor.fetchone()[0]

        cursor.execute("SELECT COUNT(*) FROM detection_logs;")
        total_logs = cursor.fetchone()[0]

        return {
            "database_connected": True,
            "database_name": database_name,
            "table": "detection_logs",
            "total_logs": total_logs
        }

    except Exception as e:
        return {
            "database_connected": False,
            "error": str(e)
        }

    finally:
        if cursor is not None:
            cursor.close()

        if conn is not None and conn.is_connected():
            conn.close()


@app.post("/predict")
def predict(data: MessageInput):
    cleaned = clean_text(data.message)

    raw_pred = model.predict([cleaned])[0]
    prediction = map_prediction(raw_pred)

    raw_confidence = None
    confidence = None

    if hasattr(model, "predict_proba"):
        proba = model.predict_proba([cleaned])[0]
        raw_confidence = float(np.max(proba) * 100)

        # Supaya output tidak terlihat terlalu absolut
        confidence = min(raw_confidence, 98.0)

    confidence_display = round(confidence, 2) if confidence is not None else None
    raw_confidence_display = round(raw_confidence, 2) if raw_confidence is not None else None

    saved_to_database = save_detection_log(
        sender_id=data.sender_id,
        chat_id=data.chat_id,
        message_text=data.message,
        cleaned_text=cleaned,
        prediction=prediction,
        confidence=confidence_display,
        model_used=MODEL_USED
    )

    return {
        "message": data.message,
        "cleaned_message": cleaned,
        "prediction": prediction,
        "confidence": confidence_display,
        "raw_confidence": raw_confidence_display,
        "model_used": MODEL_USED,
        "raw_prediction": str(raw_pred),
        "saved_to_database": saved_to_database
    }