#!/usr/bin/env python3
"""
SlateOS Self-Contained Android Quick Share (Nearby Share) Helper.

Implements the Android Quick Share LAN protocol over mDNS (_FC9F5ED42C8A._tcp),
Nearby Connections OfflineFrame, UKEY2 (NIST P-256 + SHA-512), D2D SecureMessage
(AES-256-CBC + HMAC-SHA256), and Quick Share v1 control/file frames using only
the Python 3 standard library + system OpenSSL/Avahi (with pure-Python fallbacks).

Communicates with the SlateOS GNOME Shell extension via JSON lines on stdin/stdout.
"""

import base64
import ctypes
import ctypes.util
import hashlib
import hmac
import json
import mimetypes
import os
import random
import secrets
import shutil
import socket
import string
import struct
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

# =============================================================================
# Protocol Constants
# =============================================================================

MDNS_ADDR = "224.0.0.251"
MDNS_PORT = 5353
QUICK_SHARE_SERVICE = "_FC9F5ED42C8A._tcp"
QUICK_SHARE_SERVICE_FQDN = "_FC9F5ED42C8A._tcp.local."
SERVICE_ID_HASH = bytes([0xFC, 0x9F, 0x5E])
PCP_P2P_CLUSTER = 0x23

UKEY2_AUTH_SALT = b"UKEY2 v1 auth"
UKEY2_NEXT_SALT = b"UKEY2 v1 next"
UKEY2_NEXT_PROTOCOL = "AES_256_CBC-HMAC_SHA256"
D2D_SALT = bytes.fromhex(
    "82AA55A0D397F88346CA1CEE8D3909B95F13FA7DEB1D4AB38376B8256DA85510"
)
SECURE_MESSAGE_SALT = hashlib.sha256(b"SecureMessage").digest()

# UKEY2 enums
UKEY2_MSG_ALERT = 1
UKEY2_MSG_CLIENT_INIT = 2
UKEY2_MSG_SERVER_INIT = 3
UKEY2_MSG_CLIENT_FINISH = 4
UKEY2_CIPHER_P256_SHA512 = 100
PUBLIC_KEY_TYPE_EC_P256 = 1

# SecureMessage enums
SIG_SCHEME_HMAC_SHA256 = 1
ENC_SCHEME_AES_256_CBC = 2
GCM_TYPE_DEVICE_TO_DEVICE_MESSAGE = 13

# Nearby Connections OfflineFrame V1Frame.FrameType
OFFLINE_V1_CONNECTION_REQUEST = 1
OFFLINE_V1_CONNECTION_RESPONSE = 2
OFFLINE_V1_PAYLOAD_TRANSFER = 3
OFFLINE_V1_BANDWIDTH_UPGRADE = 4
OFFLINE_V1_KEEP_ALIVE = 5
OFFLINE_V1_DISCONNECTION = 6

# Nearby Connections PayloadTransferFrame
PAYLOAD_PACKET_DATA = 1
PAYLOAD_PACKET_CONTROL = 2
PAYLOAD_TYPE_BYTES = 1
PAYLOAD_TYPE_FILE = 2
PAYLOAD_FLAG_LAST_CHUNK = 1

# Quick Share wire_format.proto V1Frame.FrameType
QS_V1_INTRODUCTION = 1
QS_V1_RESPONSE = 2
QS_V1_PAIRED_KEY_ENCRYPTION = 3
QS_V1_PAIRED_KEY_RESULT = 4
QS_V1_CERTIFICATE_INFO = 5
QS_V1_CANCEL = 6

# Quick Share statuses
QS_PAIRED_KEY_UNABLE = 3
QS_CONN_ACCEPT = 1
QS_CONN_REJECT = 2

# Device types (endpoint_info byte 0 bits 1..3)
DEVICE_TYPE_UNKNOWN = 0
DEVICE_TYPE_PHONE = 1
DEVICE_TYPE_TABLET = 2
DEVICE_TYPE_LAPTOP = 3

DEVICE_TYPE_NAMES = {
    DEVICE_TYPE_PHONE: "phone",
    DEVICE_TYPE_TABLET: "tablet",
    DEVICE_TYPE_LAPTOP: "laptop",
}

CHUNK_SIZE = 64 * 1024  # 64 KB chunks (safely under Android Nearby 512 KB max frame limit)

LOG_PATH = os.path.join(
    os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache")),
    "slateos",
    "quickshare.log",
)


def _log(msg: str) -> None:
    try:
        os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(f"[{time.strftime('%H:%M:%S')}] {msg}\n")
    except Exception:
        pass


# =============================================================================
# JSON-Lines IPC Output
# =============================================================================

_stdout_lock = threading.Lock()


def emit(payload: Dict[str, Any]) -> None:
    line = json.dumps(payload, separators=(",", ":"))
    with _stdout_lock:
        try:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        except BrokenPipeError:
            pass


# =============================================================================
# Pure-Python Protobuf Wire Codec
# =============================================================================

def _encode_varint(value: int) -> bytes:
    if value < 0:
        value &= (1 << 64) - 1
    out = bytearray()
    while True:
        b = value & 0x7F
        value >>= 7
        if value:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _decode_varint(buf: bytes, pos: int) -> Tuple[int, int]:
    result = 0
    shift = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, pos
        shift += 7
        if shift > 70:
            raise ValueError("Varint too long")
    raise ValueError("Truncated varint")


def pb_varint(field_num: int, value: int) -> bytes:
    return _encode_varint((field_num << 3) | 0) + _encode_varint(value)


def pb_bytes(field_num: int, data: bytes) -> bytes:
    return _encode_varint((field_num << 3) | 2) + _encode_varint(len(data)) + data


def pb_string(field_num: int, text: str) -> bytes:
    return pb_bytes(field_num, text.encode("utf-8"))


def pb_parse(buf: bytes) -> Dict[int, List[Any]]:
    fields: Dict[int, List[Any]] = {}
    pos = 0
    end = len(buf)
    while pos < end:
        tag, pos = _decode_varint(buf, pos)
        field_num = tag >> 3
        wire_type = tag & 0x07
        if wire_type == 0:
            val, pos = _decode_varint(buf, pos)
        elif wire_type == 1:
            if pos + 8 > end:
                raise ValueError("Truncated fixed64")
            val = buf[pos : pos + 8]
            pos += 8
        elif wire_type == 2:
            length, pos = _decode_varint(buf, pos)
            if pos + length > end:
                raise ValueError("Truncated length-delimited field")
            val = buf[pos : pos + length]
            pos += length
        elif wire_type == 5:
            if pos + 4 > end:
                raise ValueError("Truncated fixed32")
            val = buf[pos : pos + 4]
            pos += 4
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire_type}")
        fields.setdefault(field_num, []).append(val)
    return fields


def pb_get_int(fields: Dict[int, List[Any]], num: int, default: int = 0) -> int:
    vals = fields.get(num)
    if not vals:
        return default
    v = vals[-1]
    if isinstance(v, int):
        if v >= (1 << 63):
            v -= (1 << 64)
        return v
    return default


def pb_get_bytes(fields: Dict[int, List[Any]], num: int, default: bytes = b"") -> bytes:
    vals = fields.get(num)
    if not vals:
        return default
    v = vals[-1]
    return v if isinstance(v, (bytes, bytearray)) else default


def pb_get_str(fields: Dict[int, List[Any]], num: int, default: str = "") -> str:
    raw = pb_get_bytes(fields, num, b"")
    if not raw:
        return default
    return raw.decode("utf-8", errors="replace")


# =============================================================================
# Pure-Python NIST P-256 (secp256r1) ECDH
# =============================================================================

_P256_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_P256_A = _P256_P - 3
_P256_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_P256_GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
_P256_GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5


def _jdouble(pt: Tuple[int, int, int]) -> Tuple[int, int, int]:
    X1, Y1, Z1 = pt
    if Z1 == 0 or Y1 == 0:
        return (0, 1, 0)
    p = _P256_P
    Y1_sq = (Y1 * Y1) % p
    S = (4 * X1 * Y1_sq) % p
    Z1_sq = (Z1 * Z1) % p
    M = (3 * (X1 - Z1_sq) * (X1 + Z1_sq)) % p
    X3 = (M * M - 2 * S) % p
    Y3 = (M * (S - X3) - 8 * Y1_sq * Y1_sq) % p
    Z3 = (2 * Y1 * Z1) % p
    return (X3, Y3, Z3)


def _jadd(p1: Tuple[int, int, int], p2: Tuple[int, int, int]) -> Tuple[int, int, int]:
    X1, Y1, Z1 = p1
    X2, Y2, Z2 = p2
    if Z1 == 0:
        return p2
    if Z2 == 0:
        return p1
    p = _P256_P
    Z1_sq = (Z1 * Z1) % p
    Z2_sq = (Z2 * Z2) % p
    U1 = (X1 * Z2_sq) % p
    U2 = (X2 * Z1_sq) % p
    S1 = (Y1 * Z2 * Z2_sq) % p
    S2 = (Y2 * Z1 * Z1_sq) % p
    if U1 == U2:
        if S1 != S2:
            return (0, 1, 0)
        return _jdouble(p1)
    H = (U2 - U1) % p
    R = (S2 - S1) % p
    H2 = (H * H) % p
    H3 = (H * H2) % p
    U1H2 = (U1 * H2) % p
    X3 = (R * R - H3 - 2 * U1H2) % p
    Y3 = (R * (U1H2 - X3) - S1 * H3) % p
    Z3 = (H * Z1 * Z2) % p
    return (X3, Y3, Z3)


def _jmul(k: int, pt: Tuple[int, int]) -> Tuple[int, int]:
    k %= _P256_N
    if k == 0:
        raise ValueError("Zero scalar")
    R = (0, 1, 0)
    Q = (pt[0] % _P256_P, pt[1] % _P256_P, 1)
    while k > 0:
        if k & 1:
            R = _jadd(R, Q)
        Q = _jdouble(Q)
        k >>= 1
    X, Y, Z = R
    if Z == 0:
        raise ValueError("Point at infinity")
    zinv = pow(Z, _P256_P - 2, _P256_P)
    zinv2 = (zinv * zinv) % _P256_P
    zinv3 = (zinv2 * zinv) % _P256_P
    return ((X * zinv2) % _P256_P, (Y * zinv3) % _P256_P)


def p256_is_on_curve(x: int, y: int) -> bool:
    if not (0 < x < _P256_P and 0 < y < _P256_P):
        return False
    return (y * y - (x * x * x + _P256_A * x + _P256_B)) % _P256_P == 0


def p256_generate_keypair() -> Tuple[int, Tuple[int, int]]:
    priv = secrets.randbelow(_P256_N - 1) + 1
    pub = _jmul(priv, (_P256_GX, _P256_GY))
    return priv, pub


def p256_ecdh(priv: int, peer_pub: Tuple[int, int]) -> bytes:
    if not p256_is_on_curve(peer_pub[0], peer_pub[1]):
        raise ValueError("Peer P-256 public key is not on curve")
    sx, _ = _jmul(priv, peer_pub)
    # UKEY2 hashes the 32-byte big-endian X coordinate with SHA-256!
    return hashlib.sha256(sx.to_bytes(32, "big")).digest()


def int_to_twos_complement(n: int) -> bytes:
    """Java BigInteger.toByteArray() big-endian signed representation (32 or 33 bytes)."""
    raw = n.to_bytes(32, "big")
    if raw[0] & 0x80:
        return b"\x00" + raw
    return raw


def twos_complement_to_int(raw: bytes) -> int:
    if not raw:
        return 0
    return int.from_bytes(raw, "big", signed=False)


# =============================================================================
# AES-256-CBC + PKCS7 (cryptography -> libcrypto ctypes -> openssl CLI)
# =============================================================================

_CRYPTO_BACKEND = "none"
_LIBCRYPTO = None

try:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes  # type: ignore

    _CRYPTO_BACKEND = "cryptography"
except Exception:
    _lib_path = ctypes.util.find_library("crypto")
    if not _lib_path:
        for cand in ("libcrypto.so.3", "libcrypto.so.1.1", "libcrypto.so"):
            try:
                ctypes.CDLL(cand)
                _lib_path = cand
                break
            except OSError:
                pass
    if _lib_path:
        try:
            _lc = ctypes.CDLL(_lib_path)
            _lc.EVP_CIPHER_CTX_new.restype = ctypes.c_void_p
            _lc.EVP_CIPHER_CTX_free.argtypes = [ctypes.c_void_p]
            _lc.EVP_aes_256_cbc.restype = ctypes.c_void_p
            _lc.EVP_EncryptInit_ex.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p
            ]
            _lc.EVP_EncryptInit_ex.restype = ctypes.c_int
            _lc.EVP_EncryptUpdate.argtypes = [
                ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_char_p, ctypes.c_int
            ]
            _lc.EVP_EncryptUpdate.restype = ctypes.c_int
            _lc.EVP_EncryptFinal_ex.argtypes = [
                ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)
            ]
            _lc.EVP_EncryptFinal_ex.restype = ctypes.c_int
            _lc.EVP_DecryptInit_ex.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p
            ]
            _lc.EVP_DecryptInit_ex.restype = ctypes.c_int
            _lc.EVP_DecryptUpdate.argtypes = [
                ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_char_p, ctypes.c_int
            ]
            _lc.EVP_DecryptUpdate.restype = ctypes.c_int
            _lc.EVP_DecryptFinal_ex.argtypes = [
                ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)
            ]
            _lc.EVP_DecryptFinal_ex.restype = ctypes.c_int
            _LIBCRYPTO = _lc
            _CRYPTO_BACKEND = "libcrypto"
        except Exception:
            _LIBCRYPTO = None

if _CRYPTO_BACKEND == "none" and shutil.which("openssl"):
    _CRYPTO_BACKEND = "openssl-cli"


def _pkcs7_pad(data: bytes, block: int = 16) -> bytes:
    pad_len = block - (len(data) % block)
    return data + bytes([pad_len] * pad_len)


def _pkcs7_unpad(data: bytes, block: int = 16) -> bytes:
    if not data or len(data) % block != 0:
        raise ValueError("Invalid padded ciphertext length")
    pad_len = data[-1]
    if pad_len < 1 or pad_len > block or data[-pad_len:] != bytes([pad_len] * pad_len):
        raise ValueError("Invalid PKCS7 padding")
    return data[:-pad_len]


def aes_256_cbc_encrypt(key: bytes, iv: bytes, plaintext: bytes) -> bytes:
    if _CRYPTO_BACKEND == "cryptography":
        cipher = Cipher(algorithms.AES(key), modes.CBC(iv))
        enc = cipher.encryptor()
        return enc.update(_pkcs7_pad(plaintext)) + enc.finalize()

    if _CRYPTO_BACKEND == "libcrypto" and _LIBCRYPTO is not None:
        ctx = _LIBCRYPTO.EVP_CIPHER_CTX_new()
        if not ctx:
            raise RuntimeError("EVP_CIPHER_CTX_new failed")
        try:
            if _LIBCRYPTO.EVP_EncryptInit_ex(ctx, _LIBCRYPTO.EVP_aes_256_cbc(), None, key, iv) != 1:
                raise RuntimeError("EVP_EncryptInit_ex failed")
            out_buf = ctypes.create_string_buffer(len(plaintext) + 32)
            out_len1 = ctypes.c_int(0)
            if _LIBCRYPTO.EVP_EncryptUpdate(ctx, out_buf, ctypes.byref(out_len1), plaintext, len(plaintext)) != 1:
                raise RuntimeError("EVP_EncryptUpdate failed")
            fin_buf = ctypes.create_string_buffer(32)
            out_len2 = ctypes.c_int(0)
            if _LIBCRYPTO.EVP_EncryptFinal_ex(ctx, fin_buf, ctypes.byref(out_len2)) != 1:
                raise RuntimeError("EVP_EncryptFinal_ex failed")
            return out_buf.raw[: out_len1.value] + fin_buf.raw[: out_len2.value]
        finally:
            _LIBCRYPTO.EVP_CIPHER_CTX_free(ctx)

    if _CRYPTO_BACKEND == "openssl-cli":
        proc = subprocess.run(
            ["openssl", "enc", "-aes-256-cbc", "-K", key.hex(), "-iv", iv.hex()],
            input=plaintext,
            capture_output=True,
            check=True,
        )
        return proc.stdout

    raise RuntimeError("No AES-256-CBC backend available (install openssl or python3-cryptography)")


def aes_256_cbc_decrypt(key: bytes, iv: bytes, ciphertext: bytes) -> bytes:
    if _CRYPTO_BACKEND == "cryptography":
        cipher = Cipher(algorithms.AES(key), modes.CBC(iv))
        dec = cipher.decryptor()
        return _pkcs7_unpad(dec.update(ciphertext) + dec.finalize())

    if _CRYPTO_BACKEND == "libcrypto" and _LIBCRYPTO is not None:
        ctx = _LIBCRYPTO.EVP_CIPHER_CTX_new()
        if not ctx:
            raise RuntimeError("EVP_CIPHER_CTX_new failed")
        try:
            if _LIBCRYPTO.EVP_DecryptInit_ex(ctx, _LIBCRYPTO.EVP_aes_256_cbc(), None, key, iv) != 1:
                raise RuntimeError("EVP_DecryptInit_ex failed")
            out_buf = ctypes.create_string_buffer(len(ciphertext) + 32)
            out_len1 = ctypes.c_int(0)
            if _LIBCRYPTO.EVP_DecryptUpdate(ctx, out_buf, ctypes.byref(out_len1), ciphertext, len(ciphertext)) != 1:
                raise RuntimeError("EVP_DecryptUpdate failed")
            fin_buf = ctypes.create_string_buffer(32)
            out_len2 = ctypes.c_int(0)
            if _LIBCRYPTO.EVP_DecryptFinal_ex(ctx, fin_buf, ctypes.byref(out_len2)) != 1:
                raise RuntimeError("EVP_DecryptFinal_ex failed")
            return out_buf.raw[: out_len1.value] + fin_buf.raw[: out_len2.value]
        finally:
            _LIBCRYPTO.EVP_CIPHER_CTX_free(ctx)

    if _CRYPTO_BACKEND == "openssl-cli":
        proc = subprocess.run(
            ["openssl", "enc", "-d", "-aes-256-cbc", "-K", key.hex(), "-iv", iv.hex()],
            input=ciphertext,
            capture_output=True,
            check=True,
        )
        return proc.stdout

    raise RuntimeError("No AES-256-CBC backend available")


def hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int = 32) -> bytes:
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    okm = bytearray()
    t = b""
    counter = 1
    while len(okm) < length:
        t = hmac.new(prk, t + info + bytes([counter]), hashlib.sha256).digest()
        okm.extend(t)
        counter += 1
    return bytes(okm[:length])


def derive_pin_code(auth_string: bytes) -> str:
    """Google Nearby Share 4-digit PIN derivation from 5-byte UKEY2 auth string."""
    h = 0
    mult = 1
    for b in auth_string[:5]:
        signed_b = b - 256 if b >= 128 else b
        h = (h + signed_b * mult) % 9973
        mult = (mult * 31) % 9973
    return f"{abs(h):04d}"


# =============================================================================
# UKEY2 + D2D SecureMessage Crypto Context
# =============================================================================

class D2DSecureContext:
    def __init__(self, next_secret: bytes, is_client: bool) -> None:
        client_key = hkdf_sha256(next_secret, D2D_SALT, b"client", 32)
        server_key = hkdf_sha256(next_secret, D2D_SALT, b"server", 32)

        client_enc = hkdf_sha256(client_key, SECURE_MESSAGE_SALT, b"ENC:2", 32)
        client_sig = hkdf_sha256(client_key, SECURE_MESSAGE_SALT, b"SIG:1", 32)
        server_enc = hkdf_sha256(server_key, SECURE_MESSAGE_SALT, b"ENC:2", 32)
        server_sig = hkdf_sha256(server_key, SECURE_MESSAGE_SALT, b"SIG:1", 32)

        if is_client:
            self.enc_key = client_enc
            self.send_sig_key = client_sig
            self.dec_key = server_enc
            self.recv_sig_key = server_sig
        else:
            self.enc_key = server_enc
            self.send_sig_key = server_sig
            self.dec_key = client_enc
            self.recv_sig_key = client_sig

        self.send_seq = 0
        self.recv_seq = 0

    def encrypt_frame(self, payload: bytes) -> bytes:
        self.send_seq += 1
        d2d_msg = pb_bytes(1, payload) + pb_varint(2, self.send_seq)
        iv = secrets.token_bytes(16)
        ciphertext = aes_256_cbc_encrypt(self.enc_key, iv, d2d_msg)
        gcm_meta = pb_varint(1, GCM_TYPE_DEVICE_TO_DEVICE_MESSAGE) + pb_varint(2, 1)
        header = (
            pb_varint(1, SIG_SCHEME_HMAC_SHA256)
            + pb_varint(2, ENC_SCHEME_AES_256_CBC)
            + pb_bytes(5, iv)
            + pb_bytes(6, gcm_meta)
        )
        header_and_body = pb_bytes(1, header) + pb_bytes(2, ciphertext)
        sig = hmac.new(self.send_sig_key, header_and_body, hashlib.sha256).digest()
        return pb_bytes(1, header_and_body) + pb_bytes(2, sig)

    def decrypt_frame(self, wire_bytes: bytes) -> bytes:
        sm = pb_parse(wire_bytes)
        header_and_body = pb_get_bytes(sm, 1)
        sig = pb_get_bytes(sm, 2)
        expected_sig = hmac.new(self.recv_sig_key, header_and_body, hashlib.sha256).digest()
        if not hmac.compare_digest(sig, expected_sig):
            raise ValueError("SecureMessage HMAC verification failed")

        hab = pb_parse(header_and_body)
        header_bytes = pb_get_bytes(hab, 1)
        body = pb_get_bytes(hab, 2)
        header = pb_parse(header_bytes)
        iv = pb_get_bytes(header, 5)
        if len(iv) != 16:
            raise ValueError("Invalid AES IV length")

        d2d_raw = aes_256_cbc_decrypt(self.dec_key, iv, body)
        d2d = pb_parse(d2d_raw)
        seq = pb_get_int(d2d, 2)
        self.recv_seq += 1
        if seq != self.recv_seq:
            raise ValueError(f"Sequence mismatch: expected {self.recv_seq}, got {seq}")
        return pb_get_bytes(d2d, 1)


def _encode_generic_public_key(pub: Tuple[int, int]) -> bytes:
    ec_pub = pb_bytes(1, int_to_twos_complement(pub[0])) + pb_bytes(2, int_to_twos_complement(pub[1]))
    return pb_varint(1, PUBLIC_KEY_TYPE_EC_P256) + pb_bytes(2, ec_pub)


def _decode_generic_public_key(raw: bytes) -> Tuple[int, int]:
    gpk = pb_parse(raw)
    ec_raw = pb_get_bytes(gpk, 2)
    ec = pb_parse(ec_raw)
    x = twos_complement_to_int(pb_get_bytes(ec, 1))
    y = twos_complement_to_int(pb_get_bytes(ec, 2))
    return (x, y)


def _encode_ukey2_msg(msg_type: int, msg_data: bytes) -> bytes:
    return pb_varint(1, msg_type) + pb_bytes(2, msg_data)


# =============================================================================
# Endpoint Info & Nearby / Quick Share Frame Builders
# =============================================================================

def build_endpoint_info(device_name: str, device_type: int = DEVICE_TYPE_LAPTOP) -> bytes:
    name_bytes = device_name.encode("utf-8")[:32]
    # Byte 0: version=0 (bits 5-7), visible=0 (bit 4), device_type (bits 1-3)
    header_byte = (device_type & 0x07) << 1
    meta = secrets.token_bytes(16)
    return bytes([header_byte]) + meta + bytes([len(name_bytes)]) + name_bytes


def parse_endpoint_info(raw: bytes) -> Tuple[str, str]:
    """Returns (display_name, device_type_str)."""
    if not raw:
        return ("", "phone")
    header = raw[0]
    visible = (header & 0x10) == 0
    dtype_val = (header >> 1) & 0x07
    dtype = DEVICE_TYPE_NAMES.get(dtype_val, "phone")
    name = ""
    if visible and len(raw) >= 18:
        name_len = raw[17]
        if name_len > 0 and len(raw) >= 18 + name_len:
            name = raw[18 : 18 + name_len].decode("utf-8", errors="replace").strip()
    return (name, dtype)


def build_mdns_instance_name(endpoint_id: str) -> str:
    ep_bytes = endpoint_id.encode("ascii")[:4].ljust(4, b"A")
    raw = bytes([PCP_P2P_CLUSTER]) + ep_bytes + SERVICE_ID_HASH + b"\x00\x00"
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def parse_mdns_instance_endpoint_id(instance_name: str) -> str:
    try:
        padded = instance_name + "=" * ((4 - len(instance_name) % 4) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        if len(raw) >= 5:
            return raw[1:5].decode("ascii", errors="ignore")
    except Exception:
        pass
    return ""


def build_offline_v1(frame_type: int, inner_field: Optional[int] = None, inner_bytes: bytes = b"") -> bytes:
    v1 = pb_varint(1, frame_type)
    if inner_field is not None:
        v1 += pb_bytes(inner_field, inner_bytes)
    return pb_varint(1, 1) + pb_bytes(2, v1)


def build_connection_request(endpoint_id: str, endpoint_info: bytes, device_name: str) -> bytes:
    req = (
        pb_string(1, endpoint_id)
        + pb_string(2, device_name)
        + pb_varint(4, random.randint(1, 0x7FFFFFFF))
        + pb_varint(5, 5)  # WIFI_LAN = 5
        + pb_bytes(6, endpoint_info)
        + pb_varint(8, 5000)
        + pb_varint(9, 30000)
    )
    return build_offline_v1(OFFLINE_V1_CONNECTION_REQUEST, 2, req)


def build_offline_connection_response(accept: bool = True) -> bytes:
    resp = pb_varint(1, 0 if accept else 8012) + pb_varint(3, 1 if accept else 2)
    return build_offline_v1(OFFLINE_V1_CONNECTION_RESPONSE, 3, resp)


def build_keep_alive(ack: bool = False) -> bytes:
    ka = pb_varint(1, 1 if ack else 0)
    return build_offline_v1(OFFLINE_V1_KEEP_ALIVE, 6, ka)


def build_disconnection() -> bytes:
    return build_offline_v1(OFFLINE_V1_DISCONNECTION, 7, b"")


def build_payload_transfer_data(
    payload_id: int,
    payload_type: int,
    total_size: int,
    offset: int,
    body: bytes,
    is_last: bool,
) -> bytes:
    header = pb_varint(1, payload_id) + pb_varint(2, payload_type) + pb_varint(3, total_size)
    chunk = (
        pb_varint(1, PAYLOAD_FLAG_LAST_CHUNK if is_last else 0)
        + pb_varint(2, offset)
        + pb_bytes(3, body)
    )
    ptf = pb_varint(1, PAYLOAD_PACKET_DATA) + pb_bytes(2, header) + pb_bytes(3, chunk)
    return build_offline_v1(OFFLINE_V1_PAYLOAD_TRANSFER, 4, ptf)


def build_qs_frame(v1_type: int, inner_field: int, inner_bytes: bytes) -> bytes:
    v1 = pb_varint(1, v1_type) + pb_bytes(inner_field, inner_bytes)
    return pb_varint(1, 1) + pb_bytes(2, v1)


def guess_qs_file_type(mime: str) -> int:
    if mime.startswith("image/"):
        return 1  # IMAGE
    if mime.startswith("video/"):
        return 2  # VIDEO
    if mime == "application/vnd.android.package-archive":
        return 3  # APP
    if mime.startswith("audio/"):
        return 4  # AUDIO
    return 0  # UNKNOWN / generic file


# =============================================================================
# Framed TCP Socket Helpers
# =============================================================================

def sock_read_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("Connection closed by peer")
        buf.extend(chunk)
    return bytes(buf)


def sock_read_frame(sock: socket.socket) -> bytes:
    hdr = sock_read_exact(sock, 4)
    (length,) = struct.unpack(">I", hdr)
    if length == 0 or length > 64 * 1024 * 1024:
        raise ValueError(f"Invalid frame length: {length}")
    return sock_read_exact(sock, length)


def sock_write_frame(sock: socket.socket, data: bytes) -> None:
    sock.sendall(struct.pack(">I", len(data)) + data)


# =============================================================================
# UKEY2 Handshake (Client & Server)
# =============================================================================

def ukey2_client_handshake(sock: socket.socket) -> Tuple[D2DSecureContext, str]:
    priv, pub = p256_generate_keypair()
    gpk = _encode_generic_public_key(pub)
    client_finished_inner = pb_bytes(1, gpk)
    client_finished_msg = _encode_ukey2_msg(UKEY2_MSG_CLIENT_FINISH, client_finished_inner)
    commitment = hashlib.sha512(client_finished_msg).digest()

    cipher_commitment = pb_varint(1, UKEY2_CIPHER_P256_SHA512) + pb_bytes(2, commitment)
    client_init_inner = (
        pb_varint(1, 1)
        + pb_bytes(2, secrets.token_bytes(32))
        + pb_bytes(3, cipher_commitment)
        + pb_string(4, UKEY2_NEXT_PROTOCOL)
    )
    m1 = _encode_ukey2_msg(UKEY2_MSG_CLIENT_INIT, client_init_inner)
    sock_write_frame(sock, m1)

    m2 = sock_read_frame(sock)
    m2_pb = pb_parse(m2)
    if pb_get_int(m2_pb, 1) != UKEY2_MSG_SERVER_INIT:
        raise ValueError(f"Expected UKEY2 SERVER_INIT, got type {pb_get_int(m2_pb, 1)}")
    si = pb_parse(pb_get_bytes(m2_pb, 2))
    server_pub = _decode_generic_public_key(pb_get_bytes(si, 4))

    sock_write_frame(sock, client_finished_msg)

    dhs = p256_ecdh(priv, server_pub)
    info = m1 + m2
    auth_str = hkdf_sha256(dhs, UKEY2_AUTH_SALT, info, 32)
    next_secret = hkdf_sha256(dhs, UKEY2_NEXT_SALT, info, 32)
    return D2DSecureContext(next_secret, is_client=True), derive_pin_code(auth_str)


def ukey2_server_handshake(sock: socket.socket) -> Tuple[D2DSecureContext, str]:
    m1 = sock_read_frame(sock)
    m1_pb = pb_parse(m1)
    if pb_get_int(m1_pb, 1) != UKEY2_MSG_CLIENT_INIT:
        raise ValueError(f"Expected UKEY2 CLIENT_INIT, got type {pb_get_int(m1_pb, 1)}")
    ci = pb_parse(pb_get_bytes(m1_pb, 2))

    expected_commitment = None
    for raw_cc in ci.get(3, []):
        cc = pb_parse(raw_cc)
        if pb_get_int(cc, 1) == UKEY2_CIPHER_P256_SHA512:
            expected_commitment = pb_get_bytes(cc, 2)
            break
    if not expected_commitment:
        raise ValueError("Client did not offer P256_SHA512 cipher")

    priv, pub = p256_generate_keypair()
    gpk = _encode_generic_public_key(pub)
    server_init_inner = (
        pb_varint(1, 1)
        + pb_bytes(2, secrets.token_bytes(32))
        + pb_varint(3, UKEY2_CIPHER_P256_SHA512)
        + pb_bytes(4, gpk)
    )
    m2 = _encode_ukey2_msg(UKEY2_MSG_SERVER_INIT, server_init_inner)
    sock_write_frame(sock, m2)

    m3 = sock_read_frame(sock)
    if not hmac.compare_digest(hashlib.sha512(m3).digest(), expected_commitment):
        raise ValueError("UKEY2 commitment verification failed")
    m3_pb = pb_parse(m3)
    if pb_get_int(m3_pb, 1) != UKEY2_MSG_CLIENT_FINISH:
        raise ValueError("Expected UKEY2 CLIENT_FINISH")
    cf = pb_parse(pb_get_bytes(m3_pb, 2))
    client_pub = _decode_generic_public_key(pb_get_bytes(cf, 1))

    dhs = p256_ecdh(priv, client_pub)
    info = m1 + m2
    auth_str = hkdf_sha256(dhs, UKEY2_AUTH_SALT, info, 32)
    next_secret = hkdf_sha256(dhs, UKEY2_NEXT_SALT, info, 32)
    return D2DSecureContext(next_secret, is_client=False), derive_pin_code(auth_str)


# =============================================================================
# Encrypted Nearby Connections Session Helper
# =============================================================================

class NearbySession:
    def __init__(self, sock: socket.socket, ctx: D2DSecureContext) -> None:
        self.sock = sock
        self.ctx = ctx
        self._bytes_buffers: Dict[int, bytearray] = {}

    def send_offline(self, raw_offline: bytes) -> None:
        sock_write_frame(self.sock, self.ctx.encrypt_frame(raw_offline))

    def send_qs_bytes(self, qs_frame_bytes: bytes) -> None:
        pid = random.randint(100000, 0x7FFFFFFF)
        data_frame = build_payload_transfer_data(
            payload_id=pid,
            payload_type=PAYLOAD_TYPE_BYTES,
            total_size=len(qs_frame_bytes),
            offset=0,
            body=qs_frame_bytes,
            is_last=False,
        )
        last_frame = build_payload_transfer_data(
            payload_id=pid,
            payload_type=PAYLOAD_TYPE_BYTES,
            total_size=len(qs_frame_bytes),
            offset=len(qs_frame_bytes),
            body=b"",
            is_last=True,
        )
        self.send_offline(data_frame)
        self.send_offline(last_frame)

    def read_next_offline(self) -> Tuple[int, Dict[int, List[Any]]]:
        """Reads next decrypted OfflineFrame V1, transparently acknowledging KEEP_ALIVE."""
        while True:
            wire = sock_read_frame(self.sock)
            plain = self.ctx.decrypt_frame(wire)
            outer = pb_parse(plain)
            v1 = pb_parse(pb_get_bytes(outer, 2))
            ftype = pb_get_int(v1, 1)
            if ftype == OFFLINE_V1_KEEP_ALIVE:
                ka = pb_parse(pb_get_bytes(v1, 6))
                if pb_get_int(ka, 1) == 0:
                    self.send_offline(build_keep_alive(ack=True))
                continue
            return ftype, v1

    def pump_incoming_nonblocking(self) -> Optional[str]:
        """Handles any pending KEEP_ALIVE or DISCONNECTION from peer while sending."""
        import select as _select
        while True:
            try:
                rlist, _, _ = _select.select([self.sock], [], [], 0.0)
            except Exception:
                return None
            if not rlist:
                return None
            ftype, v1 = self.read_next_offline()
            if ftype == OFFLINE_V1_DISCONNECTION:
                return "disconnected"
            if ftype == OFFLINE_V1_PAYLOAD_TRANSFER:
                ptf = pb_parse(pb_get_bytes(v1, 4))
                if pb_get_int(ptf, 1) == PAYLOAD_PACKET_CONTROL:
                    ctrl = pb_parse(pb_get_bytes(ptf, 4))
                    if pb_get_int(ctrl, 1) == 1:  # PAYLOAD_CANCELED
                        return "canceled"
        return None

    def read_next_qs_frame(self) -> Tuple[int, Dict[int, List[Any]]]:
        """Reads encrypted Nearby frames until a complete Quick Share BYTES payload arrives."""
        while True:
            ftype, v1 = self.read_next_offline()
            if ftype == OFFLINE_V1_DISCONNECTION:
                raise EOFError("Peer disconnected")
            if ftype != OFFLINE_V1_PAYLOAD_TRANSFER:
                continue
            ptf = pb_parse(pb_get_bytes(v1, 4))
            if pb_get_int(ptf, 1) != PAYLOAD_PACKET_DATA:
                continue
            hdr = pb_parse(pb_get_bytes(ptf, 2))
            chunk = pb_parse(pb_get_bytes(ptf, 3))
            pid = pb_get_int(hdr, 1)
            ptype = pb_get_int(hdr, 2)
            if ptype != PAYLOAD_TYPE_BYTES:
                continue
            flags = pb_get_int(chunk, 1)
            body = pb_get_bytes(chunk, 3)
            buf = self._bytes_buffers.setdefault(pid, bytearray())
            if body:
                buf.extend(body)
            if flags & PAYLOAD_FLAG_LAST_CHUNK:
                raw_qs = bytes(self._bytes_buffers.pop(pid, b""))
                outer_qs = pb_parse(raw_qs)
                v1_qs = pb_parse(pb_get_bytes(outer_qs, 2))
                return pb_get_int(v1_qs, 1), v1_qs


# =============================================================================
# Quick Share Sender & Receiver
# =============================================================================

def _unique_download_path(directory: str, filename: str) -> str:
    safe_name = os.path.basename(filename).strip() or "quickshare_file"
    base, ext = os.path.splitext(safe_name)
    candidate = os.path.join(directory, safe_name)
    counter = 1
    while os.path.exists(candidate):
        candidate = os.path.join(directory, f"{base} ({counter}){ext}")
        counter += 1
    return candidate


def send_files_quick_share(
    transfer_id: str,
    ip: str,
    port: int,
    device_name: str,
    local_name: str,
    file_paths: List[str],
    cancel_event: threading.Event,
) -> Dict[str, Any]:
    valid_files = []
    total_bytes = 0
    for p in file_paths:
        if os.path.isfile(p):
            sz = os.path.getsize(p)
            mime, _ = mimetypes.guess_type(p)
            valid_files.append({
                "path": p,
                "name": os.path.basename(p),
                "size": sz,
                "mime": mime or "application/octet-stream",
                "payload_id": random.randint(1000000, 0x7FFFFFFF),
                "meta_id": random.randint(1000000, 0x7FFFFFFF),
            })
            total_bytes += sz

    if not valid_files:
        return {"ok": False, "error": "No readable files selected"}

    sock = socket.create_connection((ip, int(port)), timeout=15.0)
    try:
        sock.settimeout(30.0)
        ep_id = "".join(random.choices(string.ascii_uppercase + string.digits, k=4))
        ep_info = build_endpoint_info(local_name, DEVICE_TYPE_LAPTOP)

        emit({"event": "transfer_status", "transferId": transfer_id, "status": f"Connecting to {device_name}…"})

        # 1. Nearby Connections CONNECTION_REQUEST (plaintext)
        sock_write_frame(sock, build_connection_request(ep_id, ep_info, local_name))

        # 2. UKEY2 Client Handshake
        ctx, pin = ukey2_client_handshake(sock)
        emit({
            "event": "transfer_pin",
            "transferId": transfer_id,
            "pin": pin,
            "deviceName": device_name,
        })

        # 3. Nearby Connections CONNECTION_RESPONSE exchange (plaintext right after UKEY2)
        sock_write_frame(sock, build_offline_connection_response(True))
        peer_resp_raw = sock_read_frame(sock)
        peer_resp_v1 = pb_parse(pb_get_bytes(pb_parse(peer_resp_raw), 2))
        if pb_get_int(peer_resp_v1, 1) != OFFLINE_V1_CONNECTION_RESPONSE:
            raise ValueError("Peer did not accept Nearby connection")

        session = NearbySession(sock, ctx)

        # 4. Quick Share PairedKeyEncryption exchange
        pke = pb_bytes(1, secrets.token_bytes(72)) + pb_bytes(2, secrets.token_bytes(6))
        session.send_qs_bytes(build_qs_frame(QS_V1_PAIRED_KEY_ENCRYPTION, 4, pke))
        ftype, _ = session.read_next_qs_frame()
        if ftype != QS_V1_PAIRED_KEY_ENCRYPTION:
            raise ValueError(f"Expected PAIRED_KEY_ENCRYPTION, got {ftype}")

        # 5. Quick Share PairedKeyResult exchange (UNABLE -> falls back to PIN prompt on phone)
        pkr = pb_varint(1, QS_PAIRED_KEY_UNABLE)
        session.send_qs_bytes(build_qs_frame(QS_V1_PAIRED_KEY_RESULT, 5, pkr))
        ftype, _ = session.read_next_qs_frame()
        if ftype != QS_V1_PAIRED_KEY_RESULT:
            raise ValueError(f"Expected PAIRED_KEY_RESULT, got {ftype}")

        # 6. Send IntroductionFrame with all FileMetadata
        intro_buf = bytearray()
        for f in valid_files:
            fm = (
                pb_string(1, f["name"])
                + pb_varint(2, guess_qs_file_type(f["mime"]))
                + pb_varint(3, f["payload_id"])
                + pb_varint(4, f["size"])
                + pb_string(5, f["mime"])
                + pb_varint(6, f["meta_id"])
            )
            intro_buf.extend(pb_bytes(1, fm))
        session.send_qs_bytes(build_qs_frame(QS_V1_INTRODUCTION, 2, bytes(intro_buf)))

        emit({
            "event": "transfer_status",
            "transferId": transfer_id,
            "status": f"Waiting for {device_name} to accept (PIN {pin})…",
        })

        # 7. Wait for Android user to Accept / Decline (ignore intermediate info frames, handle keep-alives)
        _log(f"send[{transfer_id}]: IntroductionFrame sent ({len(valid_files)} files, {total_bytes} B), waiting for Accept")
        sock.settimeout(90.0)
        while True:
            if cancel_event.is_set():
                session.send_offline(build_disconnection())
                return {"ok": False, "error": "Cancelled"}
            ftype, v1_qs = session.read_next_qs_frame()
            _log(f"send[{transfer_id}]: received QS frame type={ftype}")
            if ftype == QS_V1_CANCEL:
                session.send_offline(build_disconnection())
                return {"ok": False, "error": "Cancelled on device"}
            if ftype == QS_V1_RESPONSE:
                break
            # Ignore QS_V1_CERTIFICATE_INFO (5) or extra status frames before user taps Accept

        conn_resp = pb_parse(pb_get_bytes(v1_qs, 3))
        status = pb_get_int(conn_resp, 1)
        _log(f"send[{transfer_id}]: ConnectionResponse status={status}")
        if status != QS_CONN_ACCEPT:
            msg = "Declined on device" if status == QS_CONN_REJECT else f"Rejected (status {status})"
            session.send_offline(build_disconnection())
            return {"ok": False, "error": msg}

        # 8. Stream file payloads in 64 KB chunks
        sock.settimeout(30.0)
        sent_total = 0
        last_emit_ts = 0.0
        for f in valid_files:
            _log(f"send[{transfer_id}]: streaming {f['name']} ({f['size']} B, pid={f['payload_id']})")
            offset = 0
            with open(f["path"], "rb") as fh:
                while True:
                    if cancel_event.is_set():
                        session.send_offline(build_disconnection())
                        return {"ok": False, "error": "Cancelled"}
                    peer_ev = session.pump_incoming_nonblocking()
                    if peer_ev == "canceled":
                        return {"ok": False, "error": "Cancelled on device"}
                    if peer_ev == "disconnected":
                        return {"ok": False, "error": "Device disconnected during transfer"}

                    chunk = fh.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    frame = build_payload_transfer_data(
                        payload_id=f["payload_id"],
                        payload_type=PAYLOAD_TYPE_FILE,
                        total_size=f["size"],
                        offset=offset,
                        body=chunk,
                        is_last=False,
                    )
                    session.send_offline(frame)
                    offset += len(chunk)
                    sent_total += len(chunk)
                    now = time.monotonic()
                    if now - last_emit_ts >= 0.08 or sent_total >= total_bytes:
                        last_emit_ts = now
                        pct = int(round((sent_total / total_bytes) * 100)) if total_bytes > 0 else 100
                        emit({
                            "event": "transfer_progress",
                            "transferId": transfer_id,
                            "percent": min(100, pct),
                            "sentBytes": sent_total,
                            "totalBytes": total_bytes,
                            "fileName": f["name"],
                        })

            # Send empty LAST_CHUNK terminator for this file
            session.send_offline(build_payload_transfer_data(
                payload_id=f["payload_id"],
                payload_type=PAYLOAD_TYPE_FILE,
                total_size=f["size"],
                offset=offset,
                body=b"",
                is_last=True,
            ))
            _log(f"send[{transfer_id}]: sent LAST_CHUNK for {f['name']} at offset={offset}")

        # 9. Wait cleanly for Android to finish committing the file(s) and disconnect
        #    (closing immediately after LAST_CHUNK can abort Android's MediaStore commit!)
        sock.settimeout(4.0)
        try:
            deadline = time.monotonic() + 6.0
            while time.monotonic() < deadline:
                sock.settimeout(max(0.2, deadline - time.monotonic()))
                ft, _ = session.read_next_offline()
                _log(f"send[{transfer_id}]: post-transfer peer frame type={ft}")
                if ft == OFFLINE_V1_DISCONNECTION:
                    break
        except (EOFError, socket.timeout, OSError):
            pass

        try:
            session.send_offline(build_disconnection())
        except Exception:
            pass

        _log(f"send[{transfer_id}]: transfer complete OK")
        return {
            "ok": True,
            "count": len(valid_files),
            "totalBytes": total_bytes,
            "deviceName": device_name,
        }
    except Exception as e:
        _log(f"send[{transfer_id}]: FAILED with {type(e).__name__}: {e}")
        raise
    finally:
        try:
            sock.close()
        except Exception:
            pass


# =============================================================================
# mDNS Pure-Python Discovery + Avahi Hybrid Engine
# =============================================================================

def _encode_dns_name(name: str) -> bytes:
    out = bytearray()
    for part in name.rstrip(".").split("."):
        b = part.encode("utf-8")
        out.append(len(b))
        out.extend(b)
    out.append(0)
    return bytes(out)


def _decode_dns_name(packet: bytes, pos: int) -> Tuple[str, int]:
    labels = []
    orig_pos = pos
    jumped = False
    jumps = 0
    while pos < len(packet):
        length = packet[pos]
        if length == 0:
            pos += 1
            break
        if (length & 0xC0) == 0xC0:
            if pos + 1 >= len(packet):
                break
            ptr = ((length & 0x3F) << 8) | packet[pos + 1]
            if not jumped:
                orig_pos = pos + 2
                jumped = True
            pos = ptr
            jumps += 1
            if jumps > 20:
                break
        else:
            pos += 1
            labels.append(packet[pos : pos + length].decode("utf-8", errors="replace"))
            pos += length
    return ".".join(labels), (orig_pos if jumped else pos)


def _build_mdns_ptr_query(service_fqdn: str) -> bytes:
    # Standard mDNS query for PTR record (type 12, class IN=1)
    header = struct.pack(">HHHHHH", 0, 0, 1, 0, 0, 0)
    qname = _encode_dns_name(service_fqdn)
    qtail = struct.pack(">HH", 12, 1)
    return header + qname + qtail


def _parse_mdns_packet(packet: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ptrs": [], "srvs": {}, "txts": {}, "addrs": {}}
    if len(packet) < 12:
        return out
    _, flags, qdcount, ancount, nscount, arcount = struct.unpack(">HHHHHH", packet[:12])
    if not (flags & 0x8000):
        return out  # Not a response
    pos = 12
    for _ in range(qdcount):
        _, pos = _decode_dns_name(packet, pos)
        pos += 4
    total_rr = ancount + nscount + arcount
    for _ in range(total_rr):
        if pos >= len(packet):
            break
        name, pos = _decode_dns_name(packet, pos)
        if pos + 10 > len(packet):
            break
        rtype, _rclass, _ttl, rdlength = struct.unpack(">HHIH", packet[pos : pos + 10])
        pos += 10
        rdata_start = pos
        rdata_end = pos + rdlength
        if rdata_end > len(packet):
            break
        lname = name.lower()
        if rtype == 12:  # PTR
            target, _ = _decode_dns_name(packet, rdata_start)
            if QUICK_SHARE_SERVICE.lower() in lname:
                out["ptrs"].append(target)
        elif rtype == 33 and rdlength >= 6:  # SRV
            _prio, _weight, port = struct.unpack(">HHH", packet[rdata_start : rdata_start + 6])
            host, _ = _decode_dns_name(packet, rdata_start + 6)
            out["srvs"][lname] = (host.lower(), port)
        elif rtype == 16:  # TXT
            txts: Dict[str, str] = {}
            tpos = rdata_start
            while tpos < rdata_end:
                tlen = packet[tpos]
                tpos += 1
                if tpos + tlen > rdata_end:
                    break
                entry = packet[tpos : tpos + tlen].decode("utf-8", errors="replace")
                tpos += tlen
                if "=" in entry:
                    k, v = entry.split("=", 1)
                    txts[k] = v
            out["txts"][lname] = txts
        elif rtype == 1 and rdlength == 4:  # A
            ip = socket.inet_ntoa(packet[rdata_start:rdata_end])
            out["addrs"][lname] = ip
        pos = rdata_end
    return out


def _decode_txt_n_record(n_val: str) -> Tuple[str, str]:
    if not n_val:
        return ("", "phone")
    try:
        padded = n_val + "=" * ((4 - len(n_val) % 4) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        return parse_endpoint_info(raw)
    except Exception:
        return ("", "phone")


def discover_via_avahi(timeout_s: float = 1.8) -> List[Dict[str, Any]]:
    avahi_bin = shutil.which("avahi-browse")
    if not avahi_bin:
        return []
    try:
        proc = subprocess.run(
            [avahi_bin, "-t", "-r", "-p", QUICK_SHARE_SERVICE],
            capture_output=True,
            text=True,
            timeout=timeout_s + 1.5,
        )
    except Exception:
        return []

    devices: Dict[str, Dict[str, Any]] = {}
    for line in (proc.stdout or "").splitlines():
        if not line.startswith("="):
            continue
        parts = line.split(";")
        if len(parts) < 10:
            continue
        proto = parts[2]
        if proto != "IPv4":
            continue
        instance = parts[3]
        host = parts[6]
        ip = parts[7]
        try:
            port = int(parts[8])
        except ValueError:
            continue
        txt_raw = ";".join(parts[9:])
        n_val = ""
        for tok in txt_raw.split('"'):
            if tok.startswith("n="):
                n_val = tok[2:]
                break
        name, dtype = _decode_txt_n_record(n_val)
        ep_id = parse_mdns_instance_endpoint_id(instance)
        display = name or host.replace(".local", "") or f"Android ({ip})"
        key = f"{ip}:{port}"
        devices[key] = {
            "id": ep_id or key,
            "instance": instance,
            "name": display,
            "deviceType": dtype,
            "ip": ip,
            "port": port,
        }
    return list(devices.values())


def discover_via_multicast_mdns(timeout_s: float = 1.6) -> List[Dict[str, Any]]:
    srvs: Dict[str, Tuple[str, int]] = {}
    txts: Dict[str, Dict[str, str]] = {}
    addrs: Dict[str, str] = {}
    ptrs: set = set()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        except (AttributeError, OSError):
            pass
        try:
            sock.bind(("", MDNS_PORT))
            mreq = struct.pack("4s4s", socket.inet_aton(MDNS_ADDR), socket.inet_aton("0.0.0.0"))
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
        except OSError:
            sock.bind(("", 0))

        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
        query = _build_mdns_ptr_query(QUICK_SHARE_SERVICE_FQDN)
        sock.sendto(query, (MDNS_ADDR, MDNS_PORT))

        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            remaining = max(0.05, deadline - time.monotonic())
            sock.settimeout(remaining)
            try:
                data, _ = sock.recvfrom(4096)
            except socket.timeout:
                break
            except OSError:
                break
            parsed = _parse_mdns_packet(data)
            ptrs.update(parsed["ptrs"])
            srvs.update(parsed["srvs"])
            txts.update(parsed["txts"])
            addrs.update(parsed["addrs"])
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except Exception:
            pass

    devices: Dict[str, Dict[str, Any]] = {}
    for full_name, (host, port) in srvs.items():
        if QUICK_SHARE_SERVICE.lower() not in full_name:
            continue
        ip = addrs.get(host)
        if not ip:
            continue
        instance = full_name.split(".")[0]
        n_val = txts.get(full_name, {}).get("n", "")
        name, dtype = _decode_txt_n_record(n_val)
        ep_id = parse_mdns_instance_endpoint_id(instance)
        display = name or host.replace(".local", "") or f"Android ({ip})"
        key = f"{ip}:{port}"
        devices[key] = {
            "id": ep_id or key,
            "instance": instance,
            "name": display,
            "deviceType": dtype,
            "ip": ip,
            "port": port,
        }
    return list(devices.values())


# =============================================================================
# Quick Share Daemon (Discovery + Receive Server + Send Workers)
# =============================================================================

class QuickShareDaemon:
    def __init__(self) -> None:
        self.running = True
        self.device_name = socket.gethostname() or "SlateOS"
        self.endpoint_id = "".join(random.choices(string.ascii_uppercase + string.digits, k=4))
        self.receive_enabled = False
        self._recv_sock: Optional[socket.socket] = None
        self._recv_port = 0
        self._recv_thread: Optional[threading.Thread] = None
        self._avahi_pub_proc: Optional[subprocess.Popen] = None
        self._scan_lock = threading.Lock()
        self._active_cancels: Dict[str, threading.Event] = {}
        self._pending_incoming: Dict[str, Dict[str, Any]] = {}
        self._device_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}

    def _stop_receive(self) -> None:
        self.receive_enabled = False
        if self._avahi_pub_proc:
            try:
                self._avahi_pub_proc.terminate()
                self._avahi_pub_proc.wait(timeout=2)
            except Exception:
                try:
                    self._avahi_pub_proc.kill()
                except Exception:
                    pass
            self._avahi_pub_proc = None
        if self._recv_sock:
            try:
                self._recv_sock.close()
            except Exception:
                pass
            self._recv_sock = None
        self._recv_port = 0

    def set_receive(self, enabled: bool, device_name: str = "") -> None:
        clean_name = (device_name or "").strip() or socket.gethostname() or "SlateOS"
        if enabled == self.receive_enabled and clean_name == self.device_name:
            return
        self.device_name = clean_name
        self._stop_receive()
        if not enabled:
            return

        try:
            srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            srv.bind(("0.0.0.0", 0))
            srv.listen(8)
            srv.settimeout(1.0)
            self._recv_sock = srv
            self._recv_port = srv.getsockname()[1]
            self.receive_enabled = True
        except Exception as e:
            emit({"event": "error", "message": f"Quick Share receiver failed to bind: {e}"})
            return

        self._publish_mdns_service()
        self._recv_thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._recv_thread.start()

    def _publish_mdns_service(self) -> None:
        pub_bin = shutil.which("avahi-publish-service") or shutil.which("avahi-publish")
        if not pub_bin or not self._recv_port:
            return
        instance = build_mdns_instance_name(self.endpoint_id)
        ep_info = build_endpoint_info(self.device_name, DEVICE_TYPE_LAPTOP)
        n_b64 = base64.urlsafe_b64encode(ep_info).decode("ascii").rstrip("=")
        argv = (
            [pub_bin, "-s", instance, QUICK_SHARE_SERVICE, str(self._recv_port), f"n={n_b64}"]
            if pub_bin.endswith("avahi-publish")
            else [pub_bin, instance, QUICK_SHARE_SERVICE, str(self._recv_port), f"n={n_b64}"]
        )
        try:
            self._avahi_pub_proc = subprocess.Popen(
                argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
            )
        except Exception:
            self._avahi_pub_proc = None

    def _accept_loop(self) -> None:
        while self.running and self.receive_enabled and self._recv_sock:
            try:
                client_sock, addr = self._recv_sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(
                target=self._handle_incoming_client,
                args=(client_sock, addr),
                daemon=True,
            ).start()

    def _handle_incoming_client(self, sock: socket.socket, addr: Tuple[str, int]) -> None:
        transfer_id = f"in-{secrets.token_hex(4)}"
        try:
            sock.settimeout(30.0)
            # 1. Read CONNECTION_REQUEST
            req_raw = sock_read_frame(sock)
            req_v1 = pb_parse(pb_get_bytes(pb_parse(req_raw), 2))
            if pb_get_int(req_v1, 1) != OFFLINE_V1_CONNECTION_REQUEST:
                return
            conn_req = pb_parse(pb_get_bytes(req_v1, 2))
            ep_info_raw = pb_get_bytes(conn_req, 6)
            sender_name, _ = parse_endpoint_info(ep_info_raw)
            if not sender_name:
                sender_name = pb_get_str(conn_req, 2) or f"Android ({addr[0]})"

            # 2. UKEY2 Server Handshake
            ctx, pin = ukey2_server_handshake(sock)

            # 3. Nearby CONNECTION_RESPONSE exchange (plaintext)
            sock_write_frame(sock, build_offline_connection_response(True))
            _ = sock_read_frame(sock)

            session = NearbySession(sock, ctx)

            # 4. PairedKeyEncryption
            ftype, _ = session.read_next_qs_frame()
            if ftype != QS_V1_PAIRED_KEY_ENCRYPTION:
                return
            pke = pb_bytes(1, secrets.token_bytes(72)) + pb_bytes(2, secrets.token_bytes(6))
            session.send_qs_bytes(build_qs_frame(QS_V1_PAIRED_KEY_ENCRYPTION, 4, pke))

            # 5. PairedKeyResult
            ftype, _ = session.read_next_qs_frame()
            if ftype != QS_V1_PAIRED_KEY_RESULT:
                return
            session.send_qs_bytes(build_qs_frame(QS_V1_PAIRED_KEY_RESULT, 5, pb_varint(1, QS_PAIRED_KEY_UNABLE)))

            # 6. Read IntroductionFrame
            ftype, v1_qs = session.read_next_qs_frame()
            if ftype != QS_V1_INTRODUCTION:
                return
            intro = pb_parse(pb_get_bytes(v1_qs, 2))
            files_meta: Dict[int, Dict[str, Any]] = {}
            files_summary = []
            total_bytes = 0
            for raw_fm in intro.get(1, []):
                fm = pb_parse(raw_fm)
                pid = pb_get_int(fm, 3)
                fname = pb_get_str(fm, 1, "file")
                fsize = pb_get_int(fm, 4, 0)
                files_meta[pid] = {"name": fname, "size": fsize}
                files_summary.append({"name": fname, "size": fsize})
                total_bytes += fsize

            if not files_meta:
                session.send_qs_bytes(build_qs_frame(QS_V1_RESPONSE, 3, pb_varint(1, QS_CONN_REJECT)))
                return

            # Wait for user Accept / Decline via SlateOS UI
            decision_event = threading.Event()
            state = {"event": decision_event, "accept": False}
            self._pending_incoming[transfer_id] = state
            emit({
                "event": "incoming_request",
                "transferId": transfer_id,
                "senderName": sender_name,
                "pin": pin,
                "files": files_summary,
                "totalBytes": total_bytes,
            })

            answered = decision_event.wait(timeout=60.0)
            self._pending_incoming.pop(transfer_id, None)
            if not answered or not state["accept"]:
                session.send_qs_bytes(build_qs_frame(QS_V1_RESPONSE, 3, pb_varint(1, QS_CONN_REJECT)))
                session.send_offline(build_disconnection())
                return

            session.send_qs_bytes(build_qs_frame(QS_V1_RESPONSE, 3, pb_varint(1, QS_CONN_ACCEPT)))

            downloads_dir = os.path.expanduser("~/Downloads")
            os.makedirs(downloads_dir, exist_ok=True)
            open_files: Dict[int, Tuple[Any, str]] = {}
            saved_paths: List[str] = []
            received_bytes = 0
            remaining_pids = set(files_meta.keys())
            last_emit = 0.0

            try:
                while remaining_pids:
                    ftype, v1 = session.read_next_offline()
                    if ftype == OFFLINE_V1_DISCONNECTION:
                        break
                    if ftype != OFFLINE_V1_PAYLOAD_TRANSFER:
                        continue
                    ptf = pb_parse(pb_get_bytes(v1, 4))
                    if pb_get_int(ptf, 1) != PAYLOAD_PACKET_DATA:
                        continue
                    hdr = pb_parse(pb_get_bytes(ptf, 2))
                    chunk = pb_parse(pb_get_bytes(ptf, 3))
                    pid = pb_get_int(hdr, 1)
                    if pid not in files_meta:
                        continue
                    flags = pb_get_int(chunk, 1)
                    body = pb_get_bytes(chunk, 3)

                    if pid not in open_files:
                        dest = _unique_download_path(downloads_dir, files_meta[pid]["name"])
                        open_files[pid] = (open(dest, "wb"), dest)

                    fh, dest_path = open_files[pid]
                    if body:
                        fh.write(body)
                        received_bytes += len(body)
                        now = time.monotonic()
                        if now - last_emit >= 0.08 or received_bytes >= total_bytes:
                            last_emit = now
                            pct = int(round((received_bytes / total_bytes) * 100)) if total_bytes > 0 else 100
                            emit({
                                "event": "transfer_progress",
                                "transferId": transfer_id,
                                "direction": "receive",
                                "percent": min(100, pct),
                                "receivedBytes": received_bytes,
                                "totalBytes": total_bytes,
                                "fileName": files_meta[pid]["name"],
                            })

                    if flags & PAYLOAD_FLAG_LAST_CHUNK:
                        fh.close()
                        open_files.pop(pid, None)
                        saved_paths.append(dest_path)
                        remaining_pids.discard(pid)
            finally:
                for fh, _ in open_files.values():
                    try:
                        fh.close()
                    except Exception:
                        pass

            emit({
                "event": "transfer_done",
                "transferId": transfer_id,
                "direction": "receive",
                "ok": len(saved_paths) > 0,
                "senderName": sender_name,
                "savedPaths": saved_paths,
            })
        except Exception as e:
            emit({
                "event": "transfer_done",
                "transferId": transfer_id,
                "direction": "receive",
                "ok": False,
                "error": str(e),
            })
        finally:
            try:
                sock.close()
            except Exception:
                pass

    def scan_devices(self) -> None:
        if not self._scan_lock.acquire(blocking=False):
            return
        try:
            now = time.monotonic()
            merged: Dict[str, Dict[str, Any]] = {}
            for dev in discover_via_avahi(timeout_s=1.5):
                merged[f"{dev['ip']}:{dev['port']}"] = dev
            if not merged:
                for dev in discover_via_multicast_mdns(timeout_s=1.5):
                    merged[f"{dev['ip']}:{dev['port']}"] = dev

            # Update TTL cache (15s) so transient mDNS misses don't drop devices mid-drag
            for key, dev in merged.items():
                if dev.get("id") == self.endpoint_id:
                    continue
                if self._recv_port and dev.get("port") == self._recv_port:
                    continue
                self._device_cache[key] = (now, dev)

            # Evict stale entries older than 15s
            stale = [k for k, (ts, _) in self._device_cache.items() if now - ts > 15.0]
            for k in stale:
                self._device_cache.pop(k, None)

            result = [dev for _, dev in self._device_cache.values()]
            result.sort(key=lambda d: d.get("name", "").lower())
            emit({"event": "devices", "devices": result})
        finally:
            self._scan_lock.release()

    def start_send(self, cmd: Dict[str, Any]) -> None:
        transfer_id = str(cmd.get("transferId") or f"out-{secrets.token_hex(4)}")
        ip = str(cmd.get("ip") or "")
        port = int(cmd.get("port") or 0)
        device_name = str(cmd.get("deviceName") or ip)
        files = list(cmd.get("files") or [])
        cancel_ev = threading.Event()
        self._active_cancels[transfer_id] = cancel_ev

        def worker() -> None:
            try:
                res = send_files_quick_share(
                    transfer_id=transfer_id,
                    ip=ip,
                    port=port,
                    device_name=device_name,
                    local_name=self.device_name,
                    file_paths=files,
                    cancel_event=cancel_ev,
                )
                emit({
                    "event": "transfer_done",
                    "transferId": transfer_id,
                    "direction": "send",
                    **res,
                })
            except Exception as e:
                emit({
                    "event": "transfer_done",
                    "transferId": transfer_id,
                    "direction": "send",
                    "ok": False,
                    "error": str(e),
                })
            finally:
                self._active_cancels.pop(transfer_id, None)

        threading.Thread(target=worker, daemon=True).start()

    def handle_command(self, cmd: Dict[str, Any]) -> None:
        action = cmd.get("cmd")
        if action == "scan":
            threading.Thread(target=self.scan_devices, daemon=True).start()
        elif action == "send":
            self.start_send(cmd)
        elif action == "cancel":
            tid = str(cmd.get("transferId") or "")
            ev = self._active_cancels.get(tid)
            if ev:
                ev.set()
        elif action == "set_receive":
            self.set_receive(bool(cmd.get("enabled", False)), str(cmd.get("deviceName", "")))
        elif action == "respond_incoming":
            tid = str(cmd.get("transferId") or "")
            pending = self._pending_incoming.get(tid)
            if pending:
                pending["accept"] = bool(cmd.get("accept", False))
                pending["event"].set()
        elif action == "quit":
            self.running = False

    def run(self) -> None:
        emit({"event": "ready", "cryptoBackend": _CRYPTO_BACKEND})
        for raw_line in sys.stdin:
            if not self.running:
                break
            line = raw_line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
                if isinstance(cmd, dict):
                    self.handle_command(cmd)
            except Exception as e:
                emit({"event": "error", "message": f"Invalid command: {e}"})
        self._stop_receive()


# =============================================================================
# Built-in End-to-End Loopback Self-Test (--self-test)
# =============================================================================

def run_self_test() -> int:
    print(f"[Self-Test] Crypto backend: {_CRYPTO_BACKEND}")
    # 1. P-256 ECDH symmetry
    priv_a, pub_a = p256_generate_keypair()
    priv_b, pub_b = p256_generate_keypair()
    sec_a = p256_ecdh(priv_a, pub_b)
    sec_b = p256_ecdh(priv_b, pub_a)
    assert sec_a == sec_b and len(sec_a) == 32, "P-256 ECDH mismatch"
    print("[Self-Test] P-256 ECDH: OK")

    # 2. AES-256-CBC round-trip
    k = secrets.token_bytes(32)
    iv = secrets.token_bytes(16)
    pt = b"SlateOS Quick Share test payload!" * 17
    ct = aes_256_cbc_encrypt(k, iv, pt)
    assert aes_256_cbc_decrypt(k, iv, ct) == pt, "AES-256-CBC round-trip failed"
    print("[Self-Test] AES-256-CBC: OK")

    # 3. Endpoint info encode/decode
    ei = build_endpoint_info("Pixel 9 Pro", DEVICE_TYPE_PHONE)
    name, dtype = parse_endpoint_info(ei)
    assert name == "Pixel 9 Pro" and dtype == "phone", f"Endpoint info mismatch: {name}, {dtype}"
    print("[Self-Test] Endpoint info codec: OK")

    # 4. Full TCP loopback Quick Share transfer (UKEY2 + D2D SecureMessage + File Chunks)
    test_data = secrets.token_bytes(600 * 1024)  # 600 KB (> 1 chunk)
    with tempfile.TemporaryDirectory() as tmpdir:
        src_path = os.path.join(tmpdir, "sample_photo.jpg")
        with open(src_path, "wb") as fh:
            fh.write(test_data)

        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        recv_result: Dict[str, Any] = {}

        def server_worker() -> None:
            conn, _ = srv.accept()
            try:
                _ = sock_read_frame(conn)  # CONNECTION_REQUEST
                ctx, pin = ukey2_server_handshake(conn)
                sock_write_frame(conn, build_offline_connection_response(True))
                _ = sock_read_frame(conn)
                session = NearbySession(conn, ctx)
                assert session.read_next_qs_frame()[0] == QS_V1_PAIRED_KEY_ENCRYPTION
                session.send_qs_bytes(build_qs_frame(QS_V1_PAIRED_KEY_ENCRYPTION, 4, pb_bytes(1, b"x" * 72)))
                assert session.read_next_qs_frame()[0] == QS_V1_PAIRED_KEY_RESULT
                session.send_qs_bytes(build_qs_frame(QS_V1_PAIRED_KEY_RESULT, 5, pb_varint(1, QS_PAIRED_KEY_UNABLE)))
                ftype, v1_qs = session.read_next_qs_frame()
                assert ftype == QS_V1_INTRODUCTION
                intro = pb_parse(pb_get_bytes(v1_qs, 2))
                fm = pb_parse(intro[1][0])
                recv_result["name"] = pb_get_str(fm, 1)
                recv_result["pin"] = pin
                session.send_qs_bytes(build_qs_frame(QS_V1_RESPONSE, 3, pb_varint(1, QS_CONN_ACCEPT)))

                buf = bytearray()
                while True:
                    ft, v1 = session.read_next_offline()
                    if ft == OFFLINE_V1_DISCONNECTION:
                        break
                    if ft == OFFLINE_V1_PAYLOAD_TRANSFER:
                        ptf = pb_parse(pb_get_bytes(v1, 4))
                        chunk = pb_parse(pb_get_bytes(ptf, 3))
                        body = pb_get_bytes(chunk, 3)
                        if body:
                            buf.extend(body)
                        if pb_get_int(chunk, 1) & PAYLOAD_FLAG_LAST_CHUNK:
                            break
                recv_result["bytes"] = bytes(buf)
            finally:
                conn.close()
                srv.close()

        t = threading.Thread(target=server_worker, daemon=True)
        t.start()

        res = send_files_quick_share(
            transfer_id="selftest",
            ip="127.0.0.1",
            port=port,
            device_name="Loopback Android",
            local_name="SlateOS Test",
            file_paths=[src_path],
            cancel_event=threading.Event(),
        )
        t.join(timeout=10)
        assert res.get("ok"), f"Send failed: {res}"
        assert recv_result.get("name") == "sample_photo.jpg"
        assert recv_result.get("bytes") == test_data, "Transferred file bytes mismatch!"
        print(f"[Self-Test] Full Loopback Quick Share (600 KB, PIN {recv_result['pin']}): OK!")
    return 0


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        sys.exit(run_self_test())
    QuickShareDaemon().run()
